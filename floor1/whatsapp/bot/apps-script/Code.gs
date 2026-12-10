/**
 * Floor 1 WhatsApp Manager — sheet side (Google Apps Script, free)
 * Lives inside the "00 Floor 1 HQ" sheet (Extensions > Apps Script), deployed as a Web app.
 * The WhatsApp bot (Railway) calls it for every message; it:
 *  - logs the message to "WhatsApp Inbox" (Status New – the hourly AI check does the real work),
 *  - keeps "WhatsApp Contacts" up to date,
 *  - saves photos / videos / files into the Drive folder "WhatsApp Uploads",
 *  - returns an instant rule-based reply (help / today / tomorrow / status / tasks / got it),
 *  - hands the bot only the "WhatsApp Outbox" rows David marked Approved.
 *
 * Script properties (Project Settings > Script properties) — run setup() once to create SCRIPT_KEY:
 *  SCRIPT_KEY        long random text, same as the bot's SCRIPT_KEY
 *  OWNER_PHONE       David's own WhatsApp number, digits only with country code (e.g. 15551234567)
 *  UPLOAD_FOLDER_ID  Drive folder ID for "WhatsApp Uploads" (optional)
 */

const TZ = 'America/New_York';
const P = () => PropertiesService.getScriptProperties();
const SS = () => SpreadsheetApp.getActive();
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
  if (ids.indexOf(m.id) !== -1) return { reply: '' };           // already logged

  const now = new Date();
  const c = upsertContact(m.from, m.name, now);

  let note = m.mediaNote || '';
  if (m.media) {
    try { note = saveMedia(m); } catch (err) { note = 'Save failed: ' + err; }
  }

  const reply = autoReply(m, c);
  const where = m.isGroup ? 'Group: ' + (m.groupName || m.chat) : 'Direct';
  inbox.appendRow([fmt(now), "'" + m.from, c.name, m.id, m.type, m.text, where, reply ? 'Yes' : 'No', 'New', '', note]);
  if (reply) logOut(m.isGroup ? m.chat : m.from, c.name, reply, 'Auto reply to ' + m.id, 'Auto', 'Auto', 'Sent');
  return { reply: reply };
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

/* ---------- instant rule-based replies (free) ----------
 * Rules from David (Full Turns bot owns the jobs):
 *  - job changes (assign / done / paid / cancel) -> "Message the Full Turns bot for that."
 *  - job info only in group chats, never one-on-one
 *  - never post lockbox/alarm codes, phone numbers or prices in a group (scrub())
 */
const CHANGE_WORDS = /\b(assign|assigned|reassign|done|complete|completed|finished|paid|unpaid|cancel|cancelled|canceled|mark|reschedule|move it|change)\b/i;
const BOT_REDIRECT = 'Message the Full Turns bot for that.';

function autoReply(m, c) {
  const raw = (m.text || '').trim();
  const t = raw.toLowerCase();
  const team = c.role === 'Owner' || c.role === 'Crew';
  const command = /^(help|menu|today|tomorrow|tasks|status\b)/.test(t);
  const jobCommand = /^(today|tomorrow|status\b)/.test(t);

  if (m.isGroup) {                       // in groups: only answer team commands, never chatter
    if (!team) return '';
    if (!command) return CHANGE_WORDS.test(raw) && /\d/.test(raw) ? BOT_REDIRECT : '';
  } else if (!team) {                    // strangers / clients: one polite note per 24h
    const last = c.prev instanceof Date ? c.prev : (c.prev ? new Date(String(c.prev).replace(' ', 'T')) : null);
    if (last && !isNaN(last) && (Date.now() - last.getTime()) < 24 * 3600 * 1000) return '';
    return 'Thanks for your message. The Full Turns team has received it and will get back to you shortly.';
  } else {                               // team member one-on-one: no job talk here
    if (jobCommand) return 'Job updates are posted in the Floor 1 group. For job changes, message the Full Turns bot.';
    if (CHANGE_WORDS.test(raw)) return BOT_REDIRECT;
  }

  if (t === 'help' || t === 'menu') {
    return 'Floor 1 commands (in the group):\n• today – jobs today\n• tomorrow – jobs tomorrow\n• status <WO# or address>\n' +
      (c.role === 'Owner' ? '• tasks – your open tasks (direct message)\n' : '') +
      'To assign, finish, cancel or mark a job paid: message the Full Turns bot.';
  }
  if (t === 'today' || t === 'tomorrow') return scrub(jobsOn(t === 'today' ? 0 : 1));
  if (t.indexOf('status') === 0) return scrub(woStatus(raw.slice(6).trim()));
  if (t === 'tasks') return c.role === 'Owner' && !m.isGroup ? scrub(ownerTasks()) : '';
  if (['image', 'video', 'document'].indexOf(m.type) !== -1) {
    return 'Got it ✅ Saved for Floor 1. Job photos also go to the Full Turns bot.';
  }
  return 'Got it ✅ Logged. (Type "help" for commands.)';
}

/* Remove codes, phone numbers and prices before anything is posted. */
function scrub(text) {
  return String(text || '')
    .replace(/\b(lock ?box|alarm|gate|door|entry|access|key ?pad)( code)?\s*[:#-]?\s*[A-Za-z0-9*#-]{2,}/gi, '$1 code: (see the Full Turns bot)')
    .replace(/\bcode\s*[:#-]?\s*[A-Za-z0-9*#-]{3,}/gi, 'code: (hidden)')
    .replace(/(\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/g, '(phone hidden)')
    .replace(/\$\s?\d[\d,]*(\.\d+)?/g, '(price hidden)');
}

function woRows() {
  return SS().getSheetByName('Work Orders').getDataRange().getDisplayValues().slice(1).filter(r => r[0]);
}
function jobsOn(offset) {
  const day = Utilities.formatDate(new Date(Date.now() + offset * 86400000), TZ, 'yyyy-MM-dd');
  const list = woRows().filter(r => normDate(r[6]) === day && ['Scheduled', 'Active'].indexOf(r[10]) !== -1);
  if (!list.length) return 'No jobs scheduled for ' + day + '.';
  return 'Jobs ' + day + ':\n' + list.map(r => '• ' + r[0] + ' – ' + r[2] + (r[3] ? ' ' + r[3] : '') + ' (' + r[1] + ')' + (r[9] ? ' – crew: ' + r[9] : '')).join('\n');
}
function woStatus(q) {
  if (!q) return 'Send: status <WO# or address>';
  const ql = q.toLowerCase();
  const hits = woRows().filter(r => (r[0] + ' ' + r[2] + ' ' + r[3]).toLowerCase().indexOf(ql) !== -1).slice(0, 5);
  if (!hits.length) return 'No job found for "' + q + '".';
  return hits.map(r => r[0] + ' – ' + r[2] + (r[3] ? ' ' + r[3] : '') + '\nStatus: ' + r[10] +
    (r[6] ? ' | Scheduled: ' + normDate(r[6]) : '') + ' | Docs: ' + r[11]).join('\n\n');
}
function ownerTasks() {
  const rows = SS().getSheetByName('Tasks').getDataRange().getDisplayValues().slice(1)
    .filter(r => r[0] && r[6] === 'Owner' && (r[7] === 'Pending' || r[7] === 'In Progress'));
  if (!rows.length) return 'No open tasks 🎉';
  const pr = { High: 0, Medium: 1, Low: 2 };
  rows.sort((a, b) => (a[5] in pr ? pr[a[5]] : 3) - (b[5] in pr ? pr[b[5]] : 3));
  return 'Open tasks (' + rows.length + '):\n' + rows.slice(0, 10).map(r => '• [' + r[5] + '] ' + r[1] + (r[4] ? ' (due ' + normDate(r[4]) + ')' : '')).join('\n') +
    (rows.length > 10 ? '\n…and ' + (rows.length - 10) + ' more on the Task Board.' : '');
}

/* ---------- outbox: only rows David approved ---------- */
function outbox() {
  const sh = SS().getSheetByName('WhatsApp Outbox');
  const rows = sh.getDataRange().getValues();
  const out = [];
  for (let i = 1; i < rows.length && out.length < 10; i++) {
    const r = rows[i];
    if (r[7] === 'Approved' && (!r[8] || r[8] === 'Waiting')) {
      sh.getRange(i + 1, 9).setValue('Sending');
      const to = String(r[2]).replace(/^'/, '');
      out.push({ row: i + 1, to: to, text: /@g\.us$/.test(to) ? scrub(r[4]) : String(r[4]) });
    }
  }
  return { rows: out };
}
function markSent(d) {
  const sh = SS().getSheetByName('WhatsApp Outbox');
  sh.getRange(d.row, 9, 1, 4).setValues([[d.ok ? 'Sent' : 'Failed', d.ok ? fmt(new Date()) : '', d.id || '', d.error || '']]);
  return { ok: true };
}
function logOut(to, name, text, ref, by, approval, status) {
  const sh = SS().getSheetByName('WhatsApp Outbox');
  const id = 'O-' + Utilities.formatDate(new Date(), TZ, 'yyyyMMdd-HHmmss') + '-' + Math.floor(Math.random() * 1000);
  sh.appendRow([id, fmt(new Date()), "'" + to, name || '', text, ref, by, approval, status, fmt(new Date()), '', '']);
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
  if (!p.getProperty('OWNER_PHONE')) Logger.log('Also add a Script property OWNER_PHONE = your own WhatsApp number, digits only (e.g. 15551234567).');
}
