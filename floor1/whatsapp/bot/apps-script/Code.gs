/**
 * Floor 1 WhatsApp Manager — sheet side (Google Apps Script, free)
 * Lives inside the "00 Floor 1 HQ" sheet (Extensions > Apps Script), deployed as a Web app.
 * The WhatsApp bot (Railway) calls it for every message; it:
 *  - logs the message to "WhatsApp Inbox" (Status New – the hourly AI check does the real work),
 *  - keeps "WhatsApp Contacts" up to date,
 *  - saves photos / videos / files into the Drive folder "WhatsApp Uploads",
 *  - posts job updates in the Floor 1 group ONLY, built ONLY from the Full Turns tracker
 *    (new "Bot Log" rows + that job's "Work Orders" row), using David's fixed templates (trackerTick),
 *  - never messages anyone one-on-one,
 *  - when someone in the group says done / can't go / asks to change a job: changes nothing,
 *    tags an admin and hands it to Task Master,
 *  - hands the bot the group posts plus "WhatsApp Outbox" rows David marked Approved (group only).
 *
 * Script properties (Project Settings > Script properties) — run setup() once to create SCRIPT_KEY:
 *  SCRIPT_KEY        long random text, same as the bot's SCRIPT_KEY
 *  OWNER_PHONE       David's own WhatsApp number, digits only with country code (e.g. 15551234567)
 *  UPLOAD_FOLDER_ID  Drive folder ID for "WhatsApp Uploads" (optional)
 *  GROUP_NAME        name of Floor 1's own WhatsApp group (default "Floor 1"); GROUP_JID is filled in automatically
 *  ADMIN_NAME        who to tag when a worker can't be matched or someone asks for a change (default "David")
 *  ADMIN_PHONE       that admin's WhatsApp number, digits only (default OWNER_PHONE) – makes the tag a real @mention
 *
 * The Full Turns tracker (Adrian's bot) is READ ONLY: this script only ever reads it.
 */
const TRACKER_ID = '1JRS7ol5chi1uywz4g7IIvu-0yHuV7fzFXoeJ-eNr6s8';
const HQ_ID = '1LrDMPeFNaXe7nHtgZjwxiE0jsHE_gxLsG0GpMmuRpA8';

const TZ = 'America/New_York';
const P = () => PropertiesService.getScriptProperties();
const SS = () => SpreadsheetApp.getActive() || SpreadsheetApp.openById(HQ_ID);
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

/* ---------- incoming ---------- */
function incoming(m) {
  const inbox = SS().getSheetByName('WhatsApp Inbox');
  const ids = inbox.getRange('D2:D').getValues().flat();
  if (ids.indexOf(m.id) !== -1) return { reply: '', mentions: [] };           // already logged

  const now = new Date();
  const c = upsertContact(m.from, m.name, now);

  let note = m.mediaNote || '';
  if (m.media) {
    try { note = saveMedia(m); } catch (err) { note = 'Save failed: ' + err; }
  }

  const ans = groupReply(m, c);           // { reply, mentions } – only ever in Floor 1's group
  const where = m.isGroup ? 'Group: ' + (m.groupName || m.chat) : 'Direct';
  inbox.appendRow([fmt(now), "'" + m.from, c.name, m.id, m.type, m.text, where, ans.reply ? 'Yes' : 'No', 'New', '', note]);
  if (ans.reply) logOut(m.chat, c.name, ans.reply, 'Reply to ' + m.id, 'Auto', 'Auto (rule 3f)', 'Sent', ans.mentions);
  return ans;
}

function upsertContact(phone, name, when) {
  const sh = SS().getSheetByName('WhatsApp Contacts');
  const rows = sh.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][0]).replace(/\D/g, '') === phone) {
      const prev = rows[i][3];
      sh.getRange(i + 1, 4).setValue(fmt(when));
      return { name: rows[i][1] || name, role: rows[i][2] || 'Unknown', prev: prev };
    }
  }
  const role = phone === String(P().getProperty('OWNER_PHONE') || '').replace(/\D/g, '') ? 'Owner' : 'Unknown';
  sh.appendRow(["'" + phone, name, role, fmt(when), '', 'Added automatically']);
  return { name: name, role: role, prev: '' };
}

/* ---------- group replies (rule 3f) ----------
 * One-on-one chats: never answered. In the Floor 1 group the bot stays quiet, except when someone
 * says "done", "can't go", or asks to change a job: it changes nothing, tags an admin and hands it to Task Master.
 */
const CHANGE_WORDS = /\b(done|finished|complete|completed|can'?t go|cannot go|can not go|not going|won'?t make it|cancel|cancelled|canceled|reschedule|move it|change|assign|reassign|paid)\b/i;

function groupJid() {
  const p = P();
  return p.getProperty('GROUP_JID') || '';
}
function groupReply(m, c) {
  const none = { reply: '', mentions: [] };
  if (!m.isGroup) return none;                                   // never one-on-one
  const p = P();
  if (!p.getProperty('GROUP_JID') && (m.groupName || '') === (p.getProperty('GROUP_NAME') || 'Floor 1')) p.setProperty('GROUP_JID', m.chat);
  if (m.chat !== groupJid()) return none;                        // only Floor 1's own group
  const raw = (m.text || '').trim();
  if (!raw || !CHANGE_WORDS.test(raw)) return none;
  const wo = (raw.match(/\b\d{2,6}(-\d{1,3})?\b/) || [''])[0];
  handoffToTaskMaster(c.name || m.from, wo, raw);
  const admin = adminTag();
  return {
    reply: admin.text + ' ' + (c.name || 'Someone') + ' wrote' + (wo ? ' about WO ' + wo : '') + ': "' + scrub(raw).slice(0, 140) +
      '". Nothing was changed. Please update it in the Full Turns bot.',
    mentions: admin.mentions,
  };
}
function handoffToTaskMaster(who, wo, text) {
  const sh = SS().getSheetByName('Handoffs');
  const now = new Date();
  const id = 'H-' + Utilities.formatDate(now, TZ, 'yyyyMMdd-HHmm') + '-' + Math.random().toString(36).slice(2, 6).toUpperCase();
  sh.appendRow([id, fmt(now), 'WhatsApp Manager', 'Task Master', 'Group message needs an admin', wo || '',
    'Task for Owner: ' + who + ' wrote in the Floor 1 group' + (wo ? ' about WO ' + wo : '') + ': ' + scrub(text).slice(0, 300) +
    '. Floor 1 changed nothing; the change must be made in the Full Turns bot.', 'Pending', '', '']);
}

/* ---------- tracker → group posts (rules 3a–3e, 3g) ----------
 * Time-driven: run every minute (setup() installs the trigger).
 * Reads new "Bot Log" rows, then each touched job's row in "Work Orders" (Work Orders wins).
 * Own record in HQ tab "WhatsApp Posted" (WO #, Worker, State, Posted At, Last Post) so nothing posts twice.
 */
function trackerTick() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return;
  try {
    const p = P();
    const tr = SpreadsheetApp.openById(TRACKER_ID);               // READ ONLY: getValues / getDisplayValues only
    const logRows = tr.getSheetByName('Bot Log').getDataRange().getDisplayValues();
    const last = Number(p.getProperty('LAST_BOTLOG_ROW') || 0);
    if (!last) { seedRecord(tr); p.setProperty('LAST_BOTLOG_ROW', String(logRows.length)); return; }
    if (logRows.length <= last) return;

    const touched = [];
    logRows.slice(last).forEach(r => { const w = String(r[2] || '').trim(); if (w && w !== '-' && touched.indexOf(w) === -1) touched.push(w); });
    const jobs = trackerJobs(tr), workers = trackerWorkers(tr), rec = postedRecord();
    touched.forEach(wo => {
      const j = jobs[wo]; if (!j) return;
      const before = rec.map[wo] || { worker: '', state: '' };
      const post = buildPost(wo, j, before, workers);
      if (post) queueGroupPost(post.text, post.mentions, 'Tracker WO ' + wo);
      saveRecord(rec, wo, j.worker, j.state, post ? post.text : '');
    });
    p.setProperty('LAST_BOTLOG_ROW', String(logRows.length));
  } finally { lock.releaseLock(); }
}

function stateOf(status) {
  const s = String(status || '').toLowerCase();
  if (/cancel/.test(s)) return 'cancelled';
  if (/done|complete|invoiced|paid|closed/.test(s)) return 'done';
  return 'open';
}
function trackerJobs(tr) {
  const rows = tr.getSheetByName('Work Orders').getDataRange().getDisplayValues();
  const map = {};
  rows.slice(1).forEach(r => {
    const wo = String(r[0] || '').trim(); if (!wo || wo === '-') return;
    const link = ((r[15] + ' ' + r[16]).match(/https:\/\/drive\.google\.com\/[^\s)"]+/) || [''])[0];
    map[wo] = {
      address: [r[3], r[4]].filter(Boolean).join(', '), issue: r[5] || 'see the Full Turns bot',
      worker: String(r[7] || '').trim(), status: r[9], state: stateOf(r[9]), photos: link || 'not added yet',
    };
  });
  return map;
}
function trackerWorkers(tr) {
  return tr.getSheetByName('Workers').getDataRange().getDisplayValues().slice(1)
    .filter(r => r[0]).map(r => ({ name: String(r[0]).trim(), phone: String(r[2] || '').replace(/\D/g, '') }));
}
function postedRecord() {
  let sh = SS().getSheetByName('WhatsApp Posted');
  if (!sh) { sh = SS().insertSheet('WhatsApp Posted'); sh.appendRow(['WO #', 'Worker', 'State', 'Posted At', 'Last Post']); }
  const rows = sh.getDataRange().getValues(), map = {}, rowOf = {};
  for (let i = 1; i < rows.length; i++) { map[rows[i][0]] = { worker: rows[i][1], state: rows[i][2] }; rowOf[rows[i][0]] = i + 1; }
  return { sh: sh, map: map, rowOf: rowOf };
}
function saveRecord(rec, wo, worker, state, text) {
  const row = [wo, worker, state, text ? fmt(new Date()) : '', text || ''];
  if (rec.rowOf[wo]) {
    if (!text) row[3] = rec.sh.getRange(rec.rowOf[wo], 4).getValue(), row[4] = rec.sh.getRange(rec.rowOf[wo], 5).getValue();
    rec.sh.getRange(rec.rowOf[wo], 1, 1, 5).setValues([row]);
  } else { rec.sh.appendRow(row); rec.rowOf[wo] = rec.sh.getLastRow(); }
  rec.map[wo] = { worker: worker, state: state };
}
/** First run: remember every job as it is now, post nothing (no bulk blasts). */
function seedRecord(tr) {
  const jobs = trackerJobs(tr), rec = postedRecord();
  Object.keys(jobs).forEach(wo => { if (!rec.map[wo]) saveRecord(rec, wo, jobs[wo].worker, jobs[wo].state, ''); });
}

/* Tag people by their name in the tracker's Workers tab. Missing or matching two people → tag the admin. */
function tagsFor(workerField, workers) {
  const names = String(workerField || '').split(/\s*(?:,|&|\/|\band\b)\s*/i).filter(Boolean);
  const out = { text: [], mentions: [], unsure: false };
  names.forEach(n => {
    const hits = workers.filter(w => w.name.toLowerCase() === n.toLowerCase());
    if (hits.length !== 1) { out.unsure = true; return; }
    if (hits[0].phone) { out.text.push('@' + hits[0].phone); out.mentions.push(hits[0].phone); }
    else out.text.push('@' + hits[0].name);
  });
  if (!names.length || out.unsure) {
    const a = adminTag();
    out.text = [a.text + (names.length ? ' (couldn\'t match "' + names.join(', ') + '" in Workers)' : ' (no worker named)')];
    out.mentions = a.mentions;
  }
  return { text: out.text.join(' '), mentions: out.mentions };
}
function adminTag() {
  const p = P();
  const phone = String(p.getProperty('ADMIN_PHONE') || p.getProperty('OWNER_PHONE') || '').replace(/\D/g, '');
  return phone ? { text: '@' + phone, mentions: [phone] } : { text: '@' + (p.getProperty('ADMIN_NAME') || 'David'), mentions: [] };
}

function buildPost(wo, j, before, workers) {
  const was = before.worker || '', now = j.worker;
  const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
  const details = j.address + ', ' + j.issue + '. Photos: ' + j.photos + '.';
  let t = null;
  if (j.state === 'cancelled' && before.state !== 'cancelled') {
    t = tagsFor(now || was, workers); return post(t.text + ' WO ' + wo + ' is CANCELLED, don\'t go.', t.mentions);
  }
  if (j.state === 'done' && before.state !== 'done') {
    return post('WO ' + wo + ' done ✅ (' + (now || was || 'no worker named') + ').', []);
  }
  if (j.state !== 'open') return null;
  if (now && !was) { t = tagsFor(now, workers); return post(t.text + ' new job WO ' + wo + ': ' + details, t.mentions); }
  if (now && was && !same(now, was)) {
    const o = tagsFor(was, workers), n = tagsFor(now, workers);
    return post(o.text + ' you\'re off WO ' + wo + ', don\'t go. ' + n.text + ' it\'s yours: ' + details, o.mentions.concat(n.mentions));
  }
  if (!now && was) { t = tagsFor(was, workers); return post(t.text + ' you\'re off WO ' + wo + ', don\'t go.', t.mentions); }
  return null;
}
function post(text, mentions) { return { text: scrub(text), mentions: mentions }; }

/* Never post codes, client phone numbers, prices or payment amounts (rule 3d). */
function scrub(text) {
  return String(text || '')
    .replace(/\b(lock ?box|alarm|gate|door|entry|access|key ?pad)( code)?\s*(is)?\s*[:#-]?\s*[A-Za-z]*\d[A-Za-z0-9*#-]*/gi, '$1: ask an admin for the code')
    .replace(/\bcode\s*(is)?\s*[:#-]?\s*[A-Za-z0-9*#-]*\d[A-Za-z0-9*#-]*/gi, 'ask an admin for the code')
    .replace(/(\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/g, '(phone hidden)')
    .replace(/\$\s?\d[\d,]*(\.\d+)?/g, '(amount hidden)')
    .replace(/\b\d[\d,]*(\.\d{2})?\s?(dollars|usd)\b/gi, '(amount hidden)');
}

function queueGroupPost(text, mentions, ref) {
  const g = groupJid();
  logOut(g || 'GROUP', '', text, ref, 'WhatsApp Manager', 'Auto (rule 3)', g ? 'Waiting' : 'No group yet', mentions);
}

/* ---------- outbox: only rows David approved ---------- */
function outbox() {
  const sh = SS().getSheetByName('WhatsApp Outbox');
  const rows = sh.getDataRange().getValues();
  const out = [];
  for (let i = 1; i < rows.length && out.length < 5; i++) {     // a few at a time, never a bulk blast
    const r = rows[i];
    const ok = r[7] === 'Approved' || r[7] === 'Auto (rule 3)';
    if (!ok || (r[8] && r[8] !== 'Waiting' && r[8] !== 'No group yet')) continue;
    let to = String(r[2]).replace(/^'/, '');
    if (to === 'GROUP') { if (!groupJid()) continue; to = groupJid(); sh.getRange(i + 1, 3).setValue("'" + to); }
    if (!/@g\.us$/.test(to) && !/^newgroup:/i.test(to)) {          // rule 3: never one-on-one
      sh.getRange(i + 1, 9, 1, 4).setValues([['Blocked', '', '', 'One-on-one messages are turned off (group only)']]);
      continue;
    }
    sh.getRange(i + 1, 9).setValue('Sending');
    const mentions = String(r[12] || '').split(/[,\s]+/).filter(Boolean);
    out.push({ row: i + 1, to: to, text: scrub(r[4]), mentions: mentions });
  }
  return { rows: out };
}
function markSent(d) {
  const sh = SS().getSheetByName('WhatsApp Outbox');
  sh.getRange(d.row, 9, 1, 4).setValues([[d.ok ? 'Sent' : 'Failed', d.ok ? fmt(new Date()) : '', d.id || '', d.error || '']]);
  return { ok: true };
}
function logOut(to, name, text, ref, by, approval, status, mentions) {
  const sh = SS().getSheetByName('WhatsApp Outbox');
  const id = 'O-' + Utilities.formatDate(new Date(), TZ, 'yyyyMMdd-HHmmss') + '-' + Math.floor(Math.random() * 1000);
  sh.appendRow([id, fmt(new Date()), "'" + to, name || '', text, ref, by, approval, status, status === 'Sent' ? fmt(new Date()) : '', '', '', (mentions || []).join(', ')]);
}

/* ---------- bot status into Config ---------- */
function setStatus(d) {
  const sh = SS().getSheetByName('Config');
  const rows = sh.getDataRange().getValues();
  const val = d.status + (d.me ? ' as ' + d.me : '') + ' @ ' + fmt(new Date());
  for (let i = 0; i < rows.length; i++) if (rows[i][0] === 'whatsapp_bot_status') { sh.getRange(i + 1, 2).setValue(val); return; }
  sh.appendRow(['whatsapp_bot_status', val]);
}

/* ---------- media ---------- */
function saveMedia(m) {
  const ext = m.fileName && m.fileName.indexOf('.') !== -1 ? '' :
    '.' + ((m.mime || 'application/octet-stream').split('/')[1] || 'bin').split(';')[0];
  const name = Utilities.formatDate(new Date(), TZ, 'yyyyMMdd-HHmmss') + '_' + m.from + '_' + (m.fileName || m.type + ext);
  const blob = Utilities.newBlob(Utilities.base64Decode(m.media), m.mime || 'application/octet-stream', name);
  const fid = P().getProperty('UPLOAD_FOLDER_ID');
  const file = fid ? DriveApp.getFolderById(fid).createFile(blob) : DriveApp.createFile(blob);
  return file.getUrl();
}

/* ---------- helpers ---------- */
function fmt(d) { return Utilities.formatDate(d, TZ, 'yyyy-MM-dd HH:mm'); }
function normDate(v) {
  if (!v) return '';
  if (/^\d{5}$/.test(v)) return Utilities.formatDate(new Date(Date.UTC(1899, 11, 30) + (+v) * 86400000), 'UTC', 'yyyy-MM-dd');
  const d = new Date(v); return isNaN(d) ? String(v) : Utilities.formatDate(d, TZ, 'yyyy-MM-dd');
}

/** Run once from the editor: grants permissions, creates the secret key, and shows it to copy into Railway. */
function setup() {
  SS().getName(); DriveApp.getRootFolder();
  const p = P();
  if (!p.getProperty('SCRIPT_KEY')) p.setProperty('SCRIPT_KEY', Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, ''));
  if (!p.getProperty('UPLOAD_FOLDER_ID')) p.setProperty('UPLOAD_FOLDER_ID', '1fQdUn7freAuZ4HL6Q83QHEycQzDnk2de');
  Logger.log('Copy this into Railway as SCRIPT_KEY:  ' + p.getProperty('SCRIPT_KEY'));
  if (!ScriptApp.getProjectTriggers().some(t => t.getHandlerFunction() === 'trackerTick')) {
    ScriptApp.newTrigger('trackerTick').timeBased().everyMinutes(1).create();
  }
  SpreadsheetApp.openById(TRACKER_ID).getName();                   // read access to the Full Turns tracker
  trackerTick();                                                   // first run only remembers the current jobs
  Logger.log('Floor 1 group: create a WhatsApp group named "' + (p.getProperty('GROUP_NAME') || 'Floor 1') + '" with the spare number in it; the first message there links it.');
  if (!p.getProperty('OWNER_PHONE')) Logger.log('Also add a Script property OWNER_PHONE = your own WhatsApp number, digits only (e.g. 15551234567).');
}
