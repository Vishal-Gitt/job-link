const JOB_LINK_INDIA_OFFSET = 330 * 60 * 1000;

function parsePlacementNotice_(subject, parts, now, targetBatches = []) {
  if (!/\b(?:placement|campus drive|registration|hiring|recruitment)\b/i.test(subject) ||
      /\b(?:results?|shortlisted|pre[- ]placement (?:talk|test)|hall ticket|admit card|reporting instructions)\b/i.test(subject)) return null;

  const html = htmlMessage_(parts.html);
  const plain = messageLines_(parts.plain);
  const htmlCandidates = registrationLinks_(html.lines, html.links);
  const candidates = htmlCandidates.length ? htmlCandidates : registrationLinks_(plain, []);
  if (candidates.length !== 1 || !isRegistrationUrl_(candidates[0])) return null;

  const visibleHtml = html.lines.map(line => line.replace(/\[\[link:\d+\]\]/g, '').trim());
  const deadline = placementDeadline_(plain, now) || placementDeadline_(visibleHtml, now);
  if (deadline && deadline < now) return null;

  const lines = [...new Set([...plain, ...visibleHtml].filter(Boolean))];
  const eligibility = placementEligibility_(lines);
  const batches = [...new Set([...eligibility, subject].flatMap(line => {
    if (!/\bbatch\b|\bgraduat\w*\b|\bpassing out\b/i.test(line)) return [];
    return line.match(/\b20\d{2}\b/g) || [];
  }))];
  if (targetBatches.length && batches.length && !targetBatches.some(year => batches.includes(year))) return null;

  const employer = subject.replace(/^\s*(?:placement(?:\s+drive)?|campus\s+drive|recruitment)\s*[:–-]\s*/i, '')
    .split(/\s+[-–—]\s+(?:(?:portal\s+)?regist|\d{4}\b|reg\b|campus drive|last date)/i)[0]
    .replace(/[\r\n]/g, ' ').trim().slice(0, 125);
  const rolePrefix = /^(?:(?:job\s+)?(?:role|designation|position|profile|title|description)|responsibilities)\b\s*(?:includes?\b\s*,?|[:–-])\s*/i;
  const role = lines.filter(line => rolePrefix.test(line))
    .map(line => line.replace(rolePrefix, '')).filter(Boolean).slice(0, 2).join(' ');
  const pay = lines.find(line => /\b(?:salary|ctc|stipend|package|compensation|remuneration)\b/i.test(line) && /\d/.test(line));
  return {
    employer: employer || 'Campus placement',
    link: candidates[0],
    deadline,
    role: role ? shortenPlacementField_(role, 260) : 'Role details unavailable in the placement email',
    pay: pay ? shortenPlacementField_(pay, 260) : 'Salary undisclosed in the placement notice',
    eligibility: eligibility.length
      ? shortenPlacementField_(eligibility.join(' · '), 620)
      : 'Eligibility details unavailable in the placement notice',
  };
}

function messageLines_(text) {
  return (text || '').split(/\r?\n/).map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

function placementEligibility_(lines) {
  const selected = [];
  let remaining = 0;
  for (const line of lines) {
    const heading = line.match(/^(?:eligibility(?:\s+(?:criteria|requirements))?|eligible courses|qualification(?:s)?|who can apply|degree and specialization)\b\s*[:–-]?\s*(.*)/i);
    if (heading) {
      remaining = 10;
      if (heading[1] && !/^https?:/i.test(heading[1])) selected.push(heading[1]);
      continue;
    }
    if (/^(?:regist|last date|deadline|venue\b|reporting time|documents|selection process|job\b|salary|stipend|ctc|thanks)/i.test(line)) remaining = 0;
    const criteria = /\b(?:UG|PG|B\.?Sc|M\.?Sc|BBA|MBA|MCA|B\.?Com|bachelor|master|undergraduate|postgraduate|diploma|degrees?|streams?|batch|graduat\w*|backlogs?|arrears?|CGPA|percentage|experience|12th|10th|semester)\b|\b\d{2}\s*%/i;
    if (criteria.test(line) && !/https?:|\b(?:campus drive|registration|placement cell)\b/i.test(line) &&
        (remaining || /\b(?:batch|CGPA|backlog|arrear|minimum|years? of experience)\b/i.test(line))) {
      selected.push(line.replace(/\brefer JD\b/ig, '').replace(/\s+/g, ' ').trim());
    }
    if (remaining) remaining--;
  }
  return [...new Set(selected.filter(Boolean))].slice(0, 8);
}

function registrationLinks_(lines, anchors) {
  const label = /^(?:[-*•]\s*)?(?:please\s+)?(?:registration(?:\s+(?:link|form|portal|url))?|(?:application|apply)(?:\s+(?:link|form|portal|url|here|now|online))|register(?:\s+(?:here|now|online|below))?|link to register)\b\s*[:–-]?\s*/i;
  const links = new Set();
  for (let index = 0; index < lines.length; index++) {
    const match = lines[index].match(label);
    if (!match) continue;
    const rest = lines[index].slice(match[0].length);
    if (/^(?:deadline|closes|ends|closing date|opens)\b/i.test(rest)) continue;
    const next = lines[index + 1] || '';
    // The HTML destination is authoritative when its displayed label contains a URL.
    const currentAnchors = [...rest.matchAll(/\[\[link:(\d+)\]\]/g)];
    const followingAnchors = /^(?:click here\s*)?$/i.test(rest) && /^(?:click here\s*)?\[\[link:/i.test(next)
      ? [...next.matchAll(/\[\[link:(\d+)\]\]/g)] : [];
    const markers = currentAnchors.length ? currentAnchors : followingAnchors;
    if (markers.length) {
      for (const marker of markers) links.add(anchors[Number(marker[1])]);
      continue;
    }
    const urlPattern = /https?:\/\/[^\s<>"']+/ig;
    const urls = rest.match(urlPattern) || (/^<?https?:\/\//i.test(next) ? next.match(urlPattern) : []) || [];
    for (const url of urls) links.add(url.replace(/[.,;]+$/, ''));
  }
  return [...links];
}

function isRegistrationUrl_(url) {
  return typeof url === 'string' && /^https:\/\/(?:[a-z0-9-]+\.)+[a-z]{2,}(?::443)?(?:[/?#][^\s<>"'\\]*)?$/i.test(url);
}

function placementDeadline_(lines, now) {
  const index = lines.findIndex(line => /(?:last date|deadline|closing date|end date).{0,28}(?:registr|apply|application)|(?:registr|application).{0,28}(?:deadline|closes|closing date)|^deadline\s*[:–-]/i.test(line));
  if (index < 0) return null;
  const text = `${lines[index]} ${lines[index + 1] || ''}`;
  const dates = text.match(/\b(20\d{2})-(\d{1,2})-(\d{1,2})\b/) ||
    text.match(/\b(\d{1,2})[./-](\d{1,2})[./-](20\d{2}|\d{2})\b/) ||
    text.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(Jan\w*|Feb\w*|Mar\w*|Apr\w*|May|Jun\w*|Jul\w*|Aug\w*|Sep\w*|Oct\w*|Nov\w*|Dec\w*)(?:[\s,]+(20\d{2}))?\b/i);
  if (!dates) return null;
  const isIso = dates[1].length === 4;
  const day = Number(isIso ? dates[3] : dates[1]);
  const monthNames = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const month = /^\d+$/.test(dates[2]) ? Number(dates[2]) - 1 : monthNames.indexOf(dates[2].slice(0, 3).toLowerCase());
  let year = Number((isIso ? dates[1] : dates[3]) || new Date(now + JOB_LINK_INDIA_OFFSET).getUTCFullYear());
  if (year < 100) year += 2000;
  const afterDate = text.slice(dates.index + dates[0].length);
  const time = afterDate.match(/\b(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)\b/i);
  const time24 = afterDate.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
  const hour = time ? Number(time[1]) % 12 + (time[3].toLowerCase() === 'pm' ? 12 : 0) : Number(time24?.[1] ?? 23);
  const minute = time ? Number(time[2] || 0) : Number(time24?.[2] ?? 59);
  if (minute > 59 || (time && (Number(time[1]) < 1 || Number(time[1]) > 12))) return null;
  const local = new Date(Date.UTC(year, month, day, hour, minute, 59));
  if (local.getUTCMonth() !== month || local.getUTCDate() !== day) return null;
  return local.getTime() - JOB_LINK_INDIA_OFFSET;
}

function htmlMessage_(html) {
  const links = [];
  const text = (html || '')
    .replace(/<\s*(?:style|script)\b[^>]*>[\s\S]*?<\/\s*(?:style|script)\s*>/gi, '')
    .replace(/<a\b[^>]*?\s+href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a\s*>/gi,
      (_, double, single, unquoted, label) => {
        links.push(decodeJobLinkEntities_(double ?? single ?? unquoted).trim());
        return `${label} [[link:${links.length - 1}]] `;
      })
    .replace(/<\/?(?:br|p|li|tr|h[1-6])\b[^>]*>|<\/div>/gi, '\n')
    .replace(/<[^>]*>/g, ' ');
  return { lines: messageLines_(decodeJobLinkEntities_(text)), links };
}

function decodeJobLinkEntities_(text) {
  const named = { amp: '&', nbsp: ' ', quot: '"', apos: "'", lt: '<', gt: '>', ndash: '–', mdash: '—', rsquo: '’' };
  return text.replace(/&(?:#(x[0-9a-f]+|\d+)|([a-z]+));/gi, (entity, code, name) => {
    if (name) return named[name.toLowerCase()] || entity;
    const number = code[0].toLowerCase() === 'x' ? parseInt(code.slice(1), 16) : Number(code);
    return number > 0 && number <= 0x10ffff ? String.fromCodePoint(number) : entity;
  });
}

function shortenPlacementField_(value, maxLength) {
  return value.length <= maxLength ? value : value.slice(0, maxLength - 1).replace(/\s+\S*$/, '') + '…';
}
