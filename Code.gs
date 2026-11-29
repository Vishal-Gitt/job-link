const JOB_LINK_SCAN = 'checkPlacementMail';
const JOB_LINK_DAY = 24 * 60 * 60 * 1000;

/** Authorize the project and create one hourly trigger for this mailbox. */
function installJobLink() {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const properties = PropertiesService.getScriptProperties();
    const config = readJobLinkConfig_(properties);
    const mailbox = getJobLinkMailbox_();
    const owner = properties.getProperty('JOB_LINK_MAILBOX');
    if (owner && owner !== mailbox) throw new Error('Run setup from the mailbox that owns this project.');
    properties.setProperty('JOB_LINK_MAILBOX', mailbox);
    if (!properties.getProperty('JOB_LINK_STARTED')) {
      properties.setProperty('JOB_LINK_STARTED', String(Date.now()));
    }
    if (!ScriptApp.getProjectTriggers().some(trigger => trigger.getHandlerFunction() === JOB_LINK_SCAN)) {
      ScriptApp.newTrigger(JOB_LINK_SCAN).timeBased().everyHours(1).create();
    }
    console.info(`Hourly scan installed for ${config.senders.length} configured sender(s).`);
  } finally {
    lock.releaseLock();
  }
}

/** Send a preview to the authenticated mailbox using synthetic content. */
function sendJobLinkTest() {
  const properties = PropertiesService.getScriptProperties();
  const mailbox = getJobLinkMailbox_();
  const owner = properties.getProperty('JOB_LINK_MAILBOX');
  if (owner && owner !== mailbox) throw new Error('Run the test from the mailbox that owns this project.');
  MailApp.sendEmail(buildJobLinkMail_(mailbox, 'TEST - Job Link', {
    role: 'Graduate Software Trainee. Helps test and maintain internal applications.',
    pay: 'INR 4.2 lakh per year (example)',
    eligibility: '2027 graduating batch, minimum 60% (example)',
    link: 'https://example.com/?job-link=test',
  }, getJobLinkImage_()));
  console.info('Test alert sent to the authenticated mailbox.');
}

/** Read matching notices, then send one self-addressed alert per registration link. */
function checkPlacementMail() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;
  try {
    const properties = PropertiesService.getScriptProperties();
    const config = readJobLinkConfig_(properties);
    const mailbox = getJobLinkMailbox_();
    const state = properties.getProperties();
    const started = Number(state.JOB_LINK_STARTED);
    if (state.JOB_LINK_MAILBOX !== mailbox || !started) {
      throw new Error('Run installJobLink from the intended Gmail account first.');
    }
    const now = Date.now();
    const since = Math.floor((now - 14 * JOB_LINK_DAY) / 1000);
    for (const [key, timestamp] of Object.entries(state)) {
      if (key.startsWith('sent:') && Number(timestamp) < now - 60 * JOB_LINK_DAY) properties.deleteProperty(key);
    }
    const sources = config.senders.map(address => `from:${address}`).join(' ');
    const query = `{${sources}} after:${since} -in:spam -in:trash -in:sent -in:drafts`;
    let sent = 0;
    let image;
    for (const ref of listJobLinkMessages_(query)) {
      const messageKey = `sent:id:${ref.id}`;
      if (state[messageKey]) continue;
      const message = Gmail.Users.Messages.get('me', ref.id, { format: 'full' });
      const headers = jobLinkHeaders_(message.payload);
      const from = (headers.from || '').trim().toLowerCase();
      const address = (from.match(/<([^<>]+)>$/) || [null, from])[1];
      if (!config.senders.includes(address) || /\bdmarc=fail\b/i.test(headers['authentication-results'] || '')) continue;
      const parts = decodeJobLinkParts_(message.payload);
      const alert = parsePlacementNotice_(headers.subject || '', parts, now, config.batches);
      if (!alert || (Number(message.internalDate) < started && !alert.deadline)) continue;
      const linkKey = `sent:url:${jobLinkDigest_(alert.link)}`;
      if (!state[linkKey] && !hasJobLinkReceipt_(mailbox, alert.link, since)) {
        if (image === undefined) image = getJobLinkImage_();
        MailApp.sendEmail(buildJobLinkMail_(mailbox, `Job Link - ${alert.employer}`, alert, image));
        sent++;
      }
      const timestamp = String(now);
      properties.setProperties({ [messageKey]: timestamp, [linkKey]: timestamp });
      state[messageKey] = state[linkKey] = timestamp;
    }
    console.info(`Placement check complete. Alerts sent: ${sent}.`);
  } finally {
    lock.releaseLock();
  }
}

function readJobLinkConfig_(properties) {
  const values = key => (properties.getProperty(key) || '').split(',').map(value => value.trim()).filter(Boolean);
  const senders = [...new Set(values('PLACEMENT_SENDERS').map(value => value.toLowerCase()))];
  const batches = values('TARGET_BATCHES');
  if (!senders.length || senders.some(value => !/^[a-z0-9._+%-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(value))) {
    throw new Error('Set PLACEMENT_SENDERS to one or more email addresses in Script Properties.');
  }
  if (batches.some(value => !/^20\d{2}$/.test(value))) {
    throw new Error('Use four-digit years in TARGET_BATCHES, or leave it blank.');
  }
  return { senders, batches };
}

function getJobLinkMailbox_() {
  const mailbox = Gmail.Users.getProfile('me').emailAddress;
  if (!mailbox) throw new Error('Gmail did not return an address for the authenticated mailbox.');
  return mailbox.toLowerCase();
}

function listJobLinkMessages_(query) {
  const results = [];
  let pageToken;
  do {
    const page = Gmail.Users.Messages.list('me', { q: query, maxResults: 100, ...(pageToken && { pageToken }) });
    results.push(...(page.messages || []));
    pageToken = page.nextPageToken;
  } while (pageToken);
  return results;
}

function jobLinkHeaders_(payload) {
  return Object.fromEntries((payload.headers || []).map(header => [header.name.toLowerCase(), header.value]));
}

function decodeJobLinkParts_(payload) {
  const parts = { plain: '', html: '' };
  function visit(part) {
    if (part.filename || part.mimeType === 'message/rfc822') return;
    const field = { 'text/plain': 'plain', 'text/html': 'html' }[part.mimeType];
    const data = part.body?.data;
    if (field && data && !parts[field]) {
      try {
        // Apps Script's Gmail service can return a byte array instead of JSON's base64url string.
        const bytes = Array.isArray(data)
          ? data.map(value => (value << 24) >> 24)
          : Utilities.base64DecodeWebSafe(data.padEnd(Math.ceil(data.length / 4) * 4, '='));
        parts[field] = Utilities.newBlob(bytes).getDataAsString('UTF-8');
      } catch (error) {
        console.warn('An email body part could not be decoded. Trying the remaining parts.');
      }
    }
    (part.parts || []).forEach(visit);
  }
  visit(payload);
  return parts;
}

function jobLinkDigest_(value) {
  return Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, value)).replace(/=+$/, '');
}

function hasJobLinkReceipt_(mailbox, link, since) {
  return listJobLinkMessages_(`in:sent to:${mailbox} subject:"Job Link" after:${since}`).some(ref => {
    const message = Gmail.Users.Messages.get('me', ref.id, { format: 'full' });
    const subject = jobLinkHeaders_(message.payload).subject || '';
    if (!/^Job Link\s*[-–—]/i.test(subject)) return false;
    const parts = decodeJobLinkParts_(message.payload);
    return parts.plain.split(/\r?\n/).some(line => line.trim() === `Job Link - ${link}`) ||
      htmlMessage_(parts.html).links.includes(link);
  });
}

function getJobLinkImage_() {
  // A separate, private Apps Script file can define this constant.
  if (typeof JOB_LINK_PHOTO_BASE64 === 'undefined' || !JOB_LINK_PHOTO_BASE64) return null;
  return Utilities.newBlob(Utilities.base64Decode(JOB_LINK_PHOTO_BASE64), 'image/jpeg', 'job-link.jpg');
}

function buildJobLinkMail_(mailbox, subject, alert, image) {
  const fields = [['Job role', alert.role], ['Salary', alert.pay], ['Eligibility', alert.eligibility]];
  const href = escapeJobLinkHtml_(alert.link);
  const body = fields.map(([label, value]) => `${label} - ${value}`).join('\n\n') + `\n\nJob Link - ${alert.link}`;
  const imageLink = image
    ? `<p><a href="${href}"><img src="cid:jobLinkPhoto" alt="Open registration form" width="280" style="display:block;max-width:100%;height:auto;border:0"></a></p>`
    : '';
  const htmlBody = '<div style="font-family:Arial,sans-serif;line-height:1.5;color:#172033">' +
    fields.map(([label, value]) => `<p><strong>${label}</strong><br>${escapeJobLinkHtml_(value)}</p>`).join('') +
    imageLink + `<p><a href="${href}" style="display:inline-block;padding:9px 13px;background:#E0EAFF;color:#1E3A8A;font-weight:bold;text-decoration:underline">Job Link</a></p></div>`;
  return { to: mailbox, subject, body, htmlBody, name: 'Job Link', ...(image && { inlineImages: { jobLinkPhoto: image } }) };
}

function escapeJobLinkHtml_(value) {
  return String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}
