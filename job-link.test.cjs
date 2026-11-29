const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const programs = ['Placement.gs', 'Code.gs'].map(name => readFileSync(join(__dirname, name), 'utf8'));
const account = 'student@example.com';
const source = 'placements@college.example';
const title = 'Placement Drive: Example Company - Registration Link';
const url = 'https://forms.example.com/register?campaign=A&source=college';
const notice = [
  'Role: Software trainee. Helps maintain internal applications.',
  'Stipend: INR 25,000 per month',
  'Eligibility: M.Sc. IT, 2027 graduating batch, minimum 60%',
  `Registration: ${url}`,
  'Registration deadline: 30.11.2026 - 2 PM',
].join('\n');
const current = Date.UTC(2026, 10, 25);

function loadScript(overrides = {}) {
  const context = vm.createContext({
    console: { info() {}, warn() {} },
    Utilities: {
      base64DecodeWebSafe: value => [...Buffer.from(value, 'base64url')],
      base64EncodeWebSafe: bytes => Buffer.from(bytes).toString('base64url'),
      computeDigest: (_, value) => [...createHash('sha256').update(value).digest()],
      DigestAlgorithm: { SHA_256: 'sha256' },
      newBlob: bytes => ({ getDataAsString: () => Buffer.from(bytes).toString('utf8') }),
    },
    ...overrides,
  });
  programs.forEach(sourceCode => vm.runInContext(sourceCode, context));
  return context;
}

test('extracts labelled fields and preserves the registration URL', () => {
  const app = loadScript();
  const alert = app.parsePlacementNotice_(title, { plain: notice }, current, ['2027']);
  assert.equal(alert.employer, 'Example Company');
  assert.equal(alert.link, url);
  assert.equal(alert.role, 'Software trainee. Helps maintain internal applications.');
  assert.match(alert.pay, /25,000 per month/);
  assert.match(alert.eligibility, /minimum 60%/);
  assert.equal(alert.deadline, Date.UTC(2026, 10, 30, 8, 30, 59));
});

test('uses the HTML href exactly and rejects unsafe or ambiguous registrations', () => {
  const app = loadScript();
  const html = '<p>Registration: <a href="https://forms.example.com/register?campaign=A&amp;source=college">https://example.com/wrong</a></p>';
  assert.equal(app.parsePlacementNotice_(title, { html, plain: notice }, current).link, url);
  assert.equal(app.parsePlacementNotice_(title, { html: html.replace(/href="[^"]+"/, 'href="javascript:alert(1)"'), plain: notice }, current), null);
  assert.equal(app.parsePlacementNotice_(title, { plain: notice + '\nApply here: https://forms.example.com/other' }, current), null);
});

test('filters expired notices, other batches and result announcements', () => {
  const app = loadScript();
  assert.equal(app.parsePlacementNotice_(title, { plain: notice }, Date.UTC(2026, 11, 1)), null);
  assert.equal(app.parsePlacementNotice_(title, { plain: notice }, current, ['2028']), null);
  assert.equal(app.parsePlacementNotice_('Placement results - Example Company', { plain: notice }, current), null);
});

test('decodes Gmail byte arrays and base64url message bodies', () => {
  const app = loadScript();
  const sample = 'Salary ₹25,000';
  const parts = app.decodeJobLinkParts_({ mimeType: 'multipart/alternative', parts: [
    { mimeType: 'text/plain', body: { data: [...Buffer.from(sample)] } },
    { mimeType: 'text/html', body: { data: Buffer.from('<p>Placement</p>').toString('base64url') } },
    { mimeType: 'text/plain', filename: 'ignored.txt', body: { data: [...Buffer.from('attachment')] } },
  ] });
  assert.equal(parts.plain, sample);
  assert.equal(parts.html, '<p>Placement</p>');
});

test('escapes email text and makes the optional photo and button share a link', () => {
  const app = loadScript();
  const image = {};
  const message = app.buildJobLinkMail_(account, 'Job Link', { role: '<Analyst>', pay: '—', eligibility: 'Any degree', link: url }, image);
  const escaped = url.replace('&', '&amp;');
  assert.equal(message.to, account);
  assert.equal(message.inlineImages.jobLinkPhoto, image);
  assert.ok(message.body.endsWith(url));
  assert.equal(message.htmlBody.split(`href="${escaped}"`).length, 3);
  assert.match(message.htmlBody, /&lt;Analyst&gt;/);
  assert.equal(app.buildJobLinkMail_(account, 'Job Link', { role: 'Analyst', pay: '—', eligibility: 'Any degree', link: url }, null).inlineImages, undefined);
});

test('installs one trigger and sends once for duplicate notices and subsequent runs', () => {
  const properties = { PLACEMENT_SENDERS: source, TARGET_BATCHES: '2027' };
  const triggers = [];
  const alerts = [];
  const fakeLock = { waitLock() {}, tryLock: () => true, releaseLock() {} };
  const propertyStore = {
    getProperties: () => ({ ...properties }),
    getProperty: key => properties[key],
    setProperty: (key, value) => { properties[key] = value; },
    deleteProperty: key => { delete properties[key]; },
    setProperties: values => Object.assign(properties, values),
  };
  const futureNotice = notice.replace('30.11.2026', '30.11.2099');
  const app = loadScript({
    PropertiesService: { getScriptProperties: () => propertyStore },
    ScriptApp: {
      getProjectTriggers: () => triggers,
      newTrigger: handler => ({ timeBased: () => ({ everyHours: interval => ({ create() {
        assert.equal(interval, 1);
        triggers.push({ getHandlerFunction: () => handler });
      } }) }) }),
    },
    LockService: { getScriptLock: () => fakeLock },
    MailApp: { sendEmail: alert => alerts.push(alert) },
    Gmail: { Users: {
      getProfile: () => ({ emailAddress: account }),
      Messages: {
        list: (_, { q }) => ({ messages: q.startsWith('in:sent') ? [] : [{ id: 'm1' }, { id: 'm2' }] }),
        get: () => ({ internalDate: String(Date.now()), payload: {
          headers: [{ name: 'From', value: `Placement Office <${source}>` }, { name: 'Subject', value: title }],
          mimeType: 'text/plain', body: { data: Buffer.from(futureNotice).toString('base64url') },
        } }),
      },
    } },
  });
  app.installJobLink();
  app.installJobLink();
  app.checkPlacementMail();
  app.checkPlacementMail();
  assert.equal(triggers.length, 1);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].to, account);
});
