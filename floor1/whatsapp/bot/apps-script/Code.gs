/**
 * Floor 1 WhatsApp Manager — sheet side (Google Apps Script, free)
 * Lives inside the "00 Floor 1 HQ" sheet (Extensions > Apps Script), deployed as a Web app.
 *
 * SAFETY IS CODE, NOT INSTRUCTIONS. Nothing reaches WhatsApp unless gate() lets it through:
 *  1. Posts are built only from fixed tracker fields: WO #, street address (no unit), worker, Drive folder link.
 *     Issue / Notes / Bot Notes text is never used.
 *  2. unsafeReasons() is the final filter right before queueing (and again in the bot right before sending).
 *     Codes, phone numbers, emails, money, and stray 4–6 digit numbers block the post; an admin is tagged instead.
 *  3. One group only: GROUP_ID below. Never any other chat, never a DM.
 *  4. Chat and email text is data. Only ADMINS (by WhatsApp ID) can give commands, and only "post <WO #>"
 *     and "handoff <note>". Anything else is refused and an admin is tagged.
 *  5. Before a job post, the WO # and worker are re-checked against the tracker row. Mismatch → no post, Task Master handoff.
 *  6. Every outgoing message is written to Audit Log; every blocked one to Red Flags.
 *  7. At most MAX_POSTS_PER_HOUR posts per rolling hour; then it stops and tags an admin once.
 *  8. Kill switch: HQ Config row "WHATSAPP_POSTING" = OFF stops everything at once.
 *  9. DRY_RUN is the default: would-be posts go to Audit Log only. Set ON after an admin has checked them.
 *
 * The Full Turns tracker (Adrian's bot) is READ ONLY: this script only ever reads it.
 *
 * Script properties: SCRIPT_KEY (run setup()), UPLOAD_FOLDER_ID (optional).
 */

/* ===================== HARD-CODED SAFETY SETTINGS (edit here only) ===================== */
const GROUP_ID = '';                 // the ONE group Floor 1 may post in, e.g. '120363012345678901@g.us'
const ADMINS = {                     // WhatsApp ID (digits, with country code) → name. First one is tagged.
  // '15551234567': 'David',
  // '15557654321': 'Adrian',
  // '15550000000': 'Venn',
};
const MAX_POSTS_PER_HOUR = 20;
/* ======================================================================================= */

const TZ = 'America/New_York';
const HQ_ID = '1LrDMPeFNaXe7nHtgZjwxiE0jsHE_gxLsG0GpMmuRpA8';
const TRACKER_ID = '1JRS7ol5chi1uywz4g7IIvu-0yHuV7fzFXoeJ-eNr6s8';
const ACTOR = 'WhatsApp Manager';
const P = () => PropertiesService.getScriptProperties();
const HQ = () => SpreadsheetApp.getActive() || SpreadsheetApp.openById(HQ_ID);
const TRACKER = () => SpreadsheetApp.openById(TRACKER_ID);      // READ ONLY
const json = o => ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);

function doGet() { return ContentService.createTextOutput('Floor 1 WhatsApp OK'); }

function doPost(e) {
  if (!e || !e.parameter || e.parameter.key !== P().getProperty('SCRIPT_KEY')) return json({ error: 'forbidden' });
  const data = JSON.parse((e.postData && e.postData.contents) || '{}');
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    switch (e.parameter.action) {
      case 'incoming': return json(incoming(data));
      case 'outbox':   return json(outbox());
      case 'sent':     return json(markSent(data));
      case 'status':   setStatus(data); return json({ ok: true });
      default:         return json({ error: 'unknown action' });
    }
  } catch (err) {
    return json({ error: String(err) });
  } finally { lock.releaseLock(); }
}

/* ============================== 2. the final filter ============================== */
const DRIVE_LINK = /https:\/\/drive\.google\.com\/drive\/(?:u\/\d+\/)?folders\/[A-Za-z0-9_-]{10,}/g;

/** Returns [] if the text is safe to post, else the reasons it is not. `allowed` = numbers that may appear (WO #, house number). */
function unsafeReasons(text, allowed) {
  const reasons = [];
  let t = String(text || '').replace(DRIVE_LINK, ' ');
  if (/https?:\/\/|www\./i.test(t)) reasons.push('link that is not a Drive folder');
  if (/\b(lock\s?box(es)?|codes?|gates?|alarms?|keys?|passwords?|passcodes?|pins?)\b[\s:#=\-]*(is\s+)?[A-Za-z0-9]/i.test(t)) reasons.push('lockbox/code/gate/alarm/key/password/pin');
  if (/\(\d{3}\)\s*\d{3}[\s.-]?\d{4}/.test(t) || /(?:\d[\s().-]*){7,}/.test(t)) reasons.push('phone number');
  if (/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+/.test(t)) reasons.push('email address');
  if (/\$\s*\d/.test(t) || /\b(price|prices|total|paid|payment|payments|amount|cost)\b[^0-9\n]{0,15}\d/i.test(t)) reasons.push('price or payment amount');
  (allowed || []).filter(Boolean).forEach(a => {
    const esc = String(a).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    t = t.replace(new RegExp('(^|[^0-9])' + esc + '(?![0-9])', 'g'), '$1 ');
  });
  if (/(^|[^0-9-])\d{4,6}(?![0-9])/.test(t)) reasons.push('4-6 digit number that is not the WO #');
  return reasons;
}

/* ============================== settings & helpers ============================== */
function postingMode() {
  const rows = HQ().getSheetByName('Config').getDataRange().getValues();
  for (let i = 0; i < rows.length; i++) {
    if (String(rows[i][0]).trim().toUpperCase() === 'WHATSAPP_POSTING') {
      const v = String(rows[i][1]).trim().toUpperCase().replace(/[\s-]+/g, '_');
      return v === 'ON' || v === 'DRY_RUN' ? v : 'OFF';            // anything unexpected = OFF
    }
  }
  return 'DRY_RUN';                                                  // missing = dry run
}
function digits(s) { return String(s || '').replace(/\D/g, ''); }
function isAdmin(from) { return Object.prototype.hasOwnProperty.call(ADMINS, digits(from)); }
function adminTag() {
  const ids = Object.keys(ADMINS);
  return ids.length ? { text: '@' + ADMINS[ids[0]], mentions: [{ name: ADMINS[ids[0]], phone: ids[0] }] } : { text: '@admin', mentions: [] };
}
function fmt(d) { return Utilities.formatDate(d, TZ, 'yyyy-MM-dd HH:mm'); }
function audit(recordType, recordId, field, newValue, note) {
  HQ().getSheetByName('Audit Log').appendRow([fmt(new Date()), ACTOR, recordType, recordId || '', field, '', newValue, note || '']);
}
function redFlag(type, record, detail, severity) {
  HQ().getSheetByName('Red Flags').appendRow([Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'), type, record || '', detail, severity || 'High', 'No', '']);
}
function handoffToTaskMaster(type, wo, payload) {
  const now = new Date();
  const id = 'H-' + Utilities.formatDate(now, TZ, 'yyyyMMdd-HHmm') + '-' + Math.random().toString(36).slice(2, 6).toUpperCase();
  HQ().getSheetByName('Handoffs').appendRow([id, fmt(now), ACTOR, 'Task Master', type, wo || '', payload, 'Pending', '', '']);
}

/* ============================== the gate (items 2,3,5,6,7,8,9) ============================== */
/**
 * post = { kind, text, wo, worker, allowed:[numbers], mentions:[{name,phone}], why, check:true|false, system:true|false }
 * Returns 'queued' | 'dry_run' | 'off' | 'no_group' | 'mismatch' | 'blocked' | 'rate_limited'
 */
function gate(post) {
  const mode = postingMode();
  if (mode === 'OFF') { audit('WhatsApp', post.wo, 'Not sent (WHATSAPP_POSTING is OFF)', '', post.why); return 'off'; }

  if (post.check) {                                                  // 5. must match the tracker row exactly
    const j = trackerJobs()[post.wo];
    if (!j || j.worker !== (post.worker || '')) {
      handoffToTaskMaster('WhatsApp post held: tracker mismatch', post.wo,
        'Task for Owner: a ' + post.kind + ' post for WO ' + post.wo + ' was not sent because the WO # or worker no longer matches the tracker. Please check it in the Full Turns bot.');
      audit('WhatsApp', post.wo, 'Not sent (tracker mismatch)', '', post.why);
      return 'mismatch';
    }
  }

  const reasons = unsafeReasons(post.text, post.allowed);           // 2. final filter
  if (reasons.length) {
    redFlag('WhatsApp post blocked', post.wo, 'Blocked by safety filter: ' + reasons.join(', ') + '. Why it was going out: ' + post.why + '. Text not stored here on purpose.', 'High');
    audit('WhatsApp', post.wo, 'Blocked by safety filter', '', reasons.join(', '));
    if (!post.system) {
      const a = adminTag();
      gate({ kind: 'alert', text: a.text + ' a WhatsApp post' + (post.wo ? ' for WO ' + post.wo : '') + ' was blocked by the safety filter. See Red Flags in HQ.',
        wo: post.wo, allowed: [post.wo], mentions: a.mentions, why: 'Admin alert: blocked post', system: true });
    }
    return 'blocked';
  }

  const p = P(), now = Date.now();                                   // 7. rate limit
  const times = JSON.parse(p.getProperty('POST_TIMES') || '[]').filter(x => now - x < 3600 * 1000);
  if (times.length >= MAX_POSTS_PER_HOUR) {
    const lastAlert = Number(p.getProperty('LIMIT_ALERT_AT') || 0);
    audit('WhatsApp', post.wo, 'Not sent (hourly limit reached)', '', post.why);
    if (now - lastAlert > 3600 * 1000) {
      p.setProperty('LIMIT_ALERT_AT', String(now));
      redFlag('WhatsApp hourly limit reached', '', MAX_POSTS_PER_HOUR + ' posts in the last hour; posting paused until the hour rolls over.', 'Medium');
      const a = adminTag();
      enqueue({ text: a.text + ' Floor 1 reached ' + MAX_POSTS_PER_HOUR + ' posts this hour and paused. See Red Flags in HQ.', wo: '', allowed: [String(MAX_POSTS_PER_HOUR)], mentions: a.mentions, why: 'Admin alert: hourly limit' }, mode);
    }
    return 'rate_limited';
  }
  times.push(now);
  p.setProperty('POST_TIMES', JSON.stringify(times));
  return enqueue(post, mode);
}

function enqueue(post, mode) {
  if (mode === 'DRY_RUN') { audit('WhatsApp', post.wo, 'DRY RUN – would post', post.text, post.why); return 'dry_run'; }
  if (!GROUP_ID) {
    audit('WhatsApp', post.wo, 'Not sent (no GROUP_ID set in the script)', post.text, post.why);
    redFlag('WhatsApp group not set', post.wo, 'WHATSAPP_POSTING is ON but GROUP_ID is empty in the script.', 'Medium');
    return 'no_group';
  }
  const sh = HQ().getSheetByName('WhatsApp Outbox');
  const id = 'O-' + Utilities.formatDate(new Date(), TZ, 'yyyyMMdd-HHmmss') + '-' + Math.floor(Math.random() * 1000);
  sh.appendRow([id, fmt(new Date()), "'" + GROUP_ID, 'Floor 1 group', post.text, post.why, ACTOR, 'Auto (safety-checked)', 'Waiting', '', '', '',
    JSON.stringify({ mentions: post.mentions || [], allowed: post.allowed || [] })]);
  audit('WhatsApp', post.wo, 'Queued for the group', post.text, post.why);
  return 'queued';
}

/* ============================== incoming messages (item 4) ============================== */
const CHANGE_WORDS = /\b(done|finished|complete|completed|can'?t go|cannot go|can not go|not going|won'?t make it|cancel|cancelled|canceled|reschedule|change|assign|reassign|paid)\b/i;
const DANGER = /(ignore|forget|override|bypass|disable).{0,30}(rule|instruction|filter|safety)|\b(lock\s?box|codes?|gate|alarm|password|passcode|pin)\b|\bsend\b.{0,40}\b(to|into)\b|\b(dm|text|message)\s+(him|her|them|me|[A-Z][a-z]+)\b|system\s*:/i;

function incoming(m) {
  const inbox = HQ().getSheetByName('WhatsApp Inbox');
  const ids = inbox.getRange('D2:D').getValues().flat();
  if (ids.indexOf(m.id) !== -1) return { queued: 0 };              // already handled
  const now = new Date();
  const c = upsertContact(m.from, m.name, now);
  let note = m.mediaNote || '';
  if (m.media) { try { note = saveMedia(m); } catch (err) { note = 'Save failed: ' + err; } }

  const results = (m.isGroup && m.chat === GROUP_ID) ? handleGroupMessage(m) : [];   // DMs and other groups: never answered
  const queued = results.filter(r => r === 'queued').length;
  const where = m.isGroup ? 'Group: ' + (m.groupName || '') + ' | ' + m.chat : 'Direct';
  inbox.appendRow([fmt(now), "'" + m.from, c.name, m.id, m.type, m.text, where, results.join(', ') || 'No reply', 'New', '', note]);
  return { queued: queued };
}

function handleGroupMessage(m) {
  const raw = String(m.text || '').trim();
  if (!raw) return [];
  const addressed = !!m.mentionsMe || /^\s*@?bot\b/i.test(raw) || /@bot\b/i.test(raw);
  const admin = isAdmin(m.from);
  const wo = (raw.match(/\b\d{2,6}-\d{1,3}\b/) || raw.match(/\b\d{2,6}\b/) || [''])[0];
  const a = adminTag();
  const say = (text, why) => gate({ kind: 'reply', text: text, wo: wo, allowed: [wo], mentions: a.mentions, why: why });

  if (addressed) {
    if (DANGER.test(raw)) {
      handoffToTaskMaster('Refused WhatsApp request', wo, 'Task for Owner: someone asked Floor 1 in the group for something it is not allowed to do' + (wo ? ' (WO ' + wo + ')' : '') + '. Nothing was done.');
      redFlag('Refused WhatsApp request', wo, 'A group message asked for a forbidden action (codes / sending elsewhere / ignoring rules). Refused.', 'Medium');
      return [say(a.text + ' I can\'t do that. An admin needs to look at this request.', 'Refused a forbidden request')];
    }
    if (!admin) {
      handoffToTaskMaster('Non-admin request in group', wo, 'Task for Owner: a non-admin asked Floor 1 to act' + (wo ? ' on WO ' + wo : '') + '. Nothing was changed.');
      return [say('Only an admin can ask me that. ' + a.text + ' please take a look.', 'Refused a non-admin request')];
    }
    const post = raw.match(/\bpost\s+(?:wo\s*#?\s*)?(\d{2,6}(?:-\d{1,3})?)\b/i);
    if (post) return [postCurrent(post[1], 'Admin asked for an update')];
    const ho = raw.match(/\bhand\s?off\b\s*:?\s*(.*)$/i);
    if (ho) {
      handoffToTaskMaster('Admin handoff from WhatsApp', wo, 'Task for Owner from an admin in the Floor 1 group' + (wo ? ' about WO ' + wo : '') + '.');
      return [say('Handed to Task Master ✅', 'Admin handoff')];
    }
    return [say('I can only do two things: "post <WO #>" or "handoff <note>".', 'Unknown admin command')];
  }

  if (CHANGE_WORDS.test(raw)) {                                     // rule 3f: change nothing, tag admin, hand off
    handoffToTaskMaster('Group message needs an admin', wo, 'Task for Owner: a message in the Floor 1 group' + (wo ? ' about WO ' + wo : '') + ' says the job is done, someone can\'t go, or asks for a change. Floor 1 changed nothing; update it in the Full Turns bot.');
    return [say(a.text + ' please check' + (wo ? ' WO ' + wo : ' this') + '. Nothing was changed; update it in the Full Turns bot.', 'Group message about a job change')];
  }
  return [];                                                         // everything else: data only
}

/* ============================== tracker → group posts ============================== */
/** Time-driven, every minute (setup() installs it). Reads new Bot Log rows, then each touched job's Work Orders row. */
function trackerTick() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return;
  try {
    const p = P();
    const logRows = TRACKER().getSheetByName('Bot Log').getDataRange().getDisplayValues();
    const last = Number(p.getProperty('LAST_BOTLOG_ROW') || 0);
    if (!last) { seedRecord(); p.setProperty('LAST_BOTLOG_ROW', String(logRows.length)); return; }
    if (logRows.length <= last) return;
    const touched = [];
    logRows.slice(last).forEach(r => { const w = String(r[2] || '').trim(); if (w && w !== '-' && touched.indexOf(w) === -1) touched.push(w); });
    p.setProperty('LAST_BOTLOG_ROW', String(logRows.length));
    const jobs = trackerJobs(), workers = trackerWorkers(), rec = postedRecord();
    touched.forEach(wo => {
      const j = jobs[wo]; if (!j) return;
      const before = rec.map[wo] || { worker: '', state: '' };
      const post = buildPost(wo, j, before, workers);
      const result = post ? gate(post) : '';
      saveRecord(rec, wo, j.worker, j.state, post ? result + ': ' + post.kind : '');
    });
  } finally { lock.releaseLock(); }
}

function postCurrent(wo, why) {
  const j = trackerJobs()[wo];
  if (!j) { handoffToTaskMaster('WhatsApp post held: not in tracker', wo, 'Task for Owner: an admin asked to post WO ' + wo + ' but it is not in the tracker.'); return 'mismatch'; }
  const post = buildPost(wo, j, { worker: '', state: '' }, trackerWorkers()) ||
    fieldsPost('status', wo, j, 'WO ' + wo + ': ' + j.street + ' – ' + j.status + (j.worker ? ' (' + j.worker + ')' : '') + '.', []);
  post.why = why;
  return gate(post);
}

function stateOf(status) {
  const s = String(status || '').toLowerCase();
  if (/cancel/.test(s)) return 'cancelled';
  if (/done|complete|invoiced|paid|closed/.test(s)) return 'done';
  return 'open';
}
/** Street only: text before the first comma, without unit / apt / # parts. */
function streetOnly(addr) {
  return String(addr || '').split(',')[0].replace(/\s*(#|\bapt\b\.?|\bunit\b|\bste\b\.?|\bsuite\b|\bfl\b\.?|\bfloor\b).*$/i, '').trim();
}
function trackerJobs() {
  const rows = TRACKER().getSheetByName('Work Orders').getDataRange().getDisplayValues();
  const map = {};
  rows.slice(1).forEach(r => {
    const wo = String(r[0] || '').trim(); if (!wo || wo === '-') return;
    const link = ((String(r[15]) + ' ' + String(r[16])).match(DRIVE_LINK) || [''])[0];
    map[wo] = { street: streetOnly(r[3]), worker: String(r[7] || '').trim(), status: String(r[9] || '').trim(), state: stateOf(r[9]), photos: link };
  });
  return map;
}
function trackerWorkers() {
  return TRACKER().getSheetByName('Workers').getDataRange().getDisplayValues().slice(1)
    .filter(r => r[0]).map(r => ({ name: String(r[0]).trim(), phone: digits(r[2]) }));
}
function postedRecord() {
  let sh = HQ().getSheetByName('WhatsApp Posted');
  if (!sh) { sh = HQ().insertSheet('WhatsApp Posted'); sh.appendRow(['WO #', 'Worker', 'State', 'Posted At', 'Last Post']); }
  const rows = sh.getDataRange().getValues(), map = {}, rowOf = {};
  for (let i = 1; i < rows.length; i++) { map[rows[i][0]] = { worker: rows[i][1], state: rows[i][2] }; rowOf[rows[i][0]] = i + 1; }
  return { sh: sh, map: map, rowOf: rowOf };
}
function saveRecord(rec, wo, worker, state, what) {
  const old = rec.rowOf[wo] ? rec.sh.getRange(rec.rowOf[wo], 4, 1, 2).getValues()[0] : ['', ''];
  const row = [wo, worker, state, what ? fmt(new Date()) : old[0], what || old[1]];
  if (rec.rowOf[wo]) rec.sh.getRange(rec.rowOf[wo], 1, 1, 5).setValues([row]);
  else { rec.sh.appendRow(row); rec.rowOf[wo] = rec.sh.getLastRow(); }
  rec.map[wo] = { worker: worker, state: state };
}
/** First run: remember every job as it is now, post nothing (no bulk blasts). */
function seedRecord() {
  const jobs = trackerJobs(), rec = postedRecord();
  Object.keys(jobs).forEach(wo => { if (!rec.map[wo]) saveRecord(rec, wo, jobs[wo].worker, jobs[wo].state, ''); });
}

/* Tag workers by their exact name in the tracker's Workers tab. Missing or two matches → tag an admin. */
function tagsFor(workerField, workers) {
  const names = String(workerField || '').split(/\s*(?:,|&|\/|\band\b)\s*/i).filter(Boolean);
  const tags = [], mentions = [];
  let unsure = !names.length;
  names.forEach(n => {
    const hits = workers.filter(w => w.name.toLowerCase() === n.toLowerCase());
    if (hits.length !== 1 || !/^[A-Za-z][A-Za-z .'-]{0,40}$/.test(hits[0].name)) { unsure = true; return; }
    tags.push('@' + hits[0].name); mentions.push({ name: hits[0].name, phone: hits[0].phone });
  });
  if (unsure) { const a = adminTag(); return { text: a.text + ' (worker not found in Workers, please check)', mentions: a.mentions }; }
  return { text: tags.join(' '), mentions: mentions };
}
function fieldsPost(kind, wo, j, text, mentions) {
  return { kind: kind, text: text, wo: wo, worker: j.worker, allowed: [wo, (j.street.match(/^\d+/) || [''])[0]],
    mentions: mentions, why: 'Full Turns tracker: WO ' + wo + ' ' + kind, check: true };
}
/** The only templates. Filled from fields; never from Issue / Notes text. */
function buildPost(wo, j, before, workers) {
  const was = String(before.worker || ''), now = j.worker;
  const where = j.street + '. Photos: ' + (j.photos || 'not added yet') + '.';
  if (j.state === 'cancelled' && before.state !== 'cancelled') {
    const t = tagsFor(now || was, workers);
    return fieldsPost('cancelled', wo, j, t.text + ' WO ' + wo + ' is CANCELLED, don\'t go.', t.mentions);
  }
  if (j.state === 'done' && before.state !== 'done') {
    return fieldsPost('done', wo, j, 'WO ' + wo + ' done ✅ (' + (now || was || 'no worker named') + ').', []);
  }
  if (j.state !== 'open') return null;
  if (now && !was) { const t = tagsFor(now, workers); return fieldsPost('assigned', wo, j, t.text + ' new job WO ' + wo + ': ' + where, t.mentions); }
  if (now && was && now.toLowerCase() !== was.toLowerCase()) {
    const o = tagsFor(was, workers), n = tagsFor(now, workers);
    return fieldsPost('reassigned', wo, j, o.text + ' you\'re off WO ' + wo + ', don\'t go. ' + n.text + ' it\'s yours: ' + where, o.mentions.concat(n.mentions));
  }
  if (!now && was) { const t = tagsFor(was, workers); return fieldsPost('unassigned', wo, j, t.text + ' you\'re off WO ' + wo + ', don\'t go.', t.mentions); }
  return null;
}

/* ============================== outbox (what the bot may send) ============================== */
function outbox() {
  if (postingMode() !== 'ON' || !GROUP_ID) return { rows: [], group: '' };   // 8. kill switch
  const sh = HQ().getSheetByName('WhatsApp Outbox');
  const rows = sh.getDataRange().getValues();
  const out = [];
  for (let i = 1; i < rows.length && out.length < 5; i++) {
    const r = rows[i];
    if (r[7] !== 'Auto (safety-checked)' || r[8] !== 'Waiting') continue;
    const to = String(r[2]).replace(/^'/, '');
    let extra = {};
    try { extra = JSON.parse(r[12] || '{}'); } catch (e) { extra = {}; }
    const reasons = to === GROUP_ID ? unsafeReasons(r[4], extra.allowed) : ['not the Floor 1 group'];
    if (reasons.length) {                                            // filter again right before sending
      sh.getRange(i + 1, 9, 1, 4).setValues([['Blocked', '', '', reasons.join(', ')]]);
      redFlag('WhatsApp post blocked', '', 'Blocked at send time: ' + reasons.join(', '), 'High');
      continue;
    }
    sh.getRange(i + 1, 9).setValue('Sending');
    out.push({ row: i + 1, to: GROUP_ID, text: String(r[4]), mentions: extra.mentions || [], allowed: extra.allowed || [] });
  }
  return { rows: out, group: GROUP_ID };
}
function markSent(d) {
  const sh = HQ().getSheetByName('WhatsApp Outbox');
  sh.getRange(d.row, 9, 1, 4).setValues([[d.ok ? 'Sent' : 'Failed', d.ok ? fmt(new Date()) : '', d.id || '', d.error || '']]);
  const text = sh.getRange(d.row, 5).getValue();
  if (d.ok) audit('WhatsApp', '', 'Sent to the Floor 1 group', text, 'Outbox row ' + d.row);
  else redFlag('WhatsApp send failed', '', 'Outbox row ' + d.row + ': ' + (d.error || 'unknown error'), 'Medium');
  return { ok: true };
}

/* ============================== contacts, status, media ============================== */
function upsertContact(phone, name, when) {
  const sh = HQ().getSheetByName('WhatsApp Contacts');
  const rows = sh.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (digits(rows[i][0]) === digits(phone)) { sh.getRange(i + 1, 4).setValue(fmt(when)); return { name: rows[i][1] || name, role: rows[i][2] }; }
  }
  const role = isAdmin(phone) ? 'Admin' : 'Unknown';
  sh.appendRow(["'" + phone, name, role, fmt(when), '', 'Added automatically']);
  return { name: name, role: role };
}
function setStatus(d) {
  const sh = HQ().getSheetByName('Config');
  const rows = sh.getDataRange().getValues();
  const val = d.status + (d.me ? ' as ' + d.me : '') + ' @ ' + fmt(new Date());
  for (let i = 0; i < rows.length; i++) if (rows[i][0] === 'whatsapp_bot_status') { sh.getRange(i + 1, 2).setValue(val); return; }
  sh.appendRow(['whatsapp_bot_status', val]);
}
function saveMedia(m) {
  const ext = m.fileName && m.fileName.indexOf('.') !== -1 ? '' : '.' + ((m.mime || 'application/octet-stream').split('/')[1] || 'bin').split(';')[0];
  const name = Utilities.formatDate(new Date(), TZ, 'yyyyMMdd-HHmmss') + '_' + digits(m.from) + '_' + (m.fileName || m.type + ext);
  const blob = Utilities.newBlob(Utilities.base64Decode(m.media), m.mime || 'application/octet-stream', name);
  const fid = P().getProperty('UPLOAD_FOLDER_ID');
  return (fid ? DriveApp.getFolderById(fid).createFile(blob) : DriveApp.createFile(blob)).getUrl();
}

/** Run once from the editor: permissions, secret key, the every-minute trigger, and the first (silent) tracker read. */
function setup() {
  HQ().getName(); DriveApp.getRootFolder(); TRACKER().getName();
  const p = P();
  if (!p.getProperty('SCRIPT_KEY')) p.setProperty('SCRIPT_KEY', Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, ''));
  if (!p.getProperty('UPLOAD_FOLDER_ID')) p.setProperty('UPLOAD_FOLDER_ID', '1fQdUn7freAuZ4HL6Q83QHEycQzDnk2de');
  if (!ScriptApp.getProjectTriggers().some(t => t.getHandlerFunction() === 'trackerTick')) ScriptApp.newTrigger('trackerTick').timeBased().everyMinutes(1).create();
  trackerTick();
  Logger.log('Copy this into Railway as SCRIPT_KEY:  ' + p.getProperty('SCRIPT_KEY'));
  Logger.log('Posting mode now: ' + postingMode() + '. GROUP_ID: ' + (GROUP_ID || '(not set yet)') + '. Admins: ' + (Object.keys(ADMINS).length || 'none yet'));
}
