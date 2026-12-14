/**
 * Floor 1 WhatsApp Manager — sheet side (Google Apps Script, free)
 * Lives inside the "00 Floor 1 HQ" sheet (Extensions > Apps Script), deployed as a Web app.
 * Follows "FLOOR 1 ↔ FULL TURNS BOT: FULL INSTRUCTIONS" (Dec 11, 2026, with the Dec 11 update: Waiting, Finished, GC Reports, Job Suggestions). If this code and that document disagree,
 * the document wins: tell Adrian.
 *
 * SAFETY IS CODE:
 *  - The tracker is opened ONLY through trackerBook, used by readTrackerTab() (read values only) and appendTrackerRow,
 *    the two exceptions: it appends ONE new row, columns A to I, to "GC Reports" or "Job Suggestions". Nothing else is ever written there.
 *  - TWO trackers (Adrian, Dec 12): TRACKER_ID (the test copy until go-live) is used for EVERYTHING: trackerTick, posts,
 *    GC Reports, board fill, the WhatsApp Posted record. SUGGEST_TRACKER_ID (the real tracker) is used for Job Suggestions
 *    ONLY: append A to I to its "Job Suggestions" tab, and read its "Work Orders" + "Finished" for the "already in the
 *    tracker" check. Any other tab there throws. Not set = Job Suggestions use TRACKER_ID, as before.
 *  - Posts are built only from fields (WO #, street, worker, Drive folder link). Scope / Notes / Bot Notes text is never used.
 *  - unsafeReasons() runs when queueing and again in the bot right before sending (safety.js is the same code).
 *  - One group only (Script Property GROUP_ID, must equal Railway GROUP_ID). Never a DM.
 *  - Only admins (Script Property ADMINS, matched by phone or by WhatsApp's hidden @lid id) can give commands.
 *  - 20 posts an hour, kill switch HQ Config WHATSAPP_POSTING = OFF | DRY_RUN | ON (missing = DRY_RUN, other = OFF).
 *  - NO FLOODS: on the first run and every restart a silent snapshot (nothing posted for jobs already there); no catch-up
 *    for new group members or new Workers numbers; a failed or late send is dropped, never resent; more than
 *    MAX_POSTS_PER_RUN posts in one run = none sent, Red Flag, and HQ Config WHATSAPP_HOLD is set until an admin clears it.
 *
 * Script Properties (Project Settings > Script properties):
 *  TRACKER_ID   the tracker to read. Use the TRACKER TEST COPY first, the real one only at go-live.
 *  SUGGEST_TRACKER_ID  the tracker that receives Job Suggestions (the REAL tracker, Dec 12). Only Job Suggestions (append)
 *               and Work Orders + Finished (read) are ever touched there. Leave empty to send suggestions to TRACKER_ID.
 *  GROUP_ID     the ONE WhatsApp group, e.g. 120363012345678901@g.us
 *  ADMINS       Adrian:15551234567, Venn:15557654321, David:15550000000   (phone digits with country code)
 *  SCRIPT_KEY   created by setup(); same value in Railway
 *  UPLOAD_FOLDER_ID  optional Drive folder for WhatsApp uploads
 *  ALERT_TO     (Dec 14) the address checkFullTurnsBot emails when the Full Turns bot stops or reports a problem
 *
 * BOARD FILL (Floor 1 HQ "Work Orders" only, see boardFill()): fills EMPTY boxes on the Floor 1 Boards from what this
 * manager sees (workers, date started, photos into the job's Drive folder) and proposes "Done?" for David to confirm.
 *
 * DEC 14 PLAN (Adrian): NO WHATSAPP AT ALL. The Railway service is shut down on purpose and HQ Config WHATSAPP_POSTING
 * is OFF. setup() removes the 1-minute trackerTick trigger (posts, GC Reports, board fill) and installs only:
 *  - jobSuggestionsTick every 5 minutes: the Job Suggestions Queue → the real tracker's "Job Suggestions" (suggestTick).
 *    The Full Turns bot adds Sure yes rows to Work Orders AUTOMATICALLY (Needs Assignment). Sure no rows wait in
 *    Job Suggestions until a person changes them to yes (Adrian, Dec 14 revised).
 *  - checkFullTurnsBot every 30 minutes: reads the real tracker's "Bot Status" (B2 last check in ms, B3 problem) and
 *    emails ALERT_TO once per change (stopped / problem / ok). Read only. testFullTurnsAlert: run once by hand after install.
 * The WhatsApp code below stays in the file but nothing calls it on a schedule. Floor 1 never suggests or fills a worker.
 */

const TZ = 'America/New_York';
const HQ_ID = '1LrDMPeFNaXe7nHtgZjwxiE0jsHE_gxLsG0GpMmuRpA8';
const ACTOR = 'WhatsApp Manager';
const MAX_POSTS_PER_HOUR = 20;
const MAX_POSTS_PER_RUN = 5;         // more than this in one tracker run = send none, Red Flag, hold for a human
const STALE_SEND_MINUTES = 10;       // an Outbox row not sent within this time is dropped, never sent late
const RESNAPSHOT_GAP_MINUTES = 15;   // trackerTick silent this long (paused, trigger removed, outage) = restart = new snapshot
const STATUSES = ['Needs Assignment', 'Needs Review', 'Assigned', 'Waiting', 'Scheduled', 'In Progress', 'Completed', 'Invoiced', 'Paid', 'Cancelled'];
const P = () => PropertiesService.getScriptProperties();
const prop = k => String(P().getProperty(k) || '').trim();
const HQ = () => SpreadsheetApp.getActive() || SpreadsheetApp.openById(HQ_ID);
const json = o => ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);

function doGet() { return ContentService.createTextOutput('Floor 1 WhatsApp OK'); }

function doPost(e) {
  if (!e || !e.parameter || !prop('SCRIPT_KEY') || e.parameter.key !== prop('SCRIPT_KEY')) return json({ error: 'forbidden' });
  const data = JSON.parse((e.postData && e.postData.contents) || '{}');
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    switch (e.parameter.action) {
      case 'incoming': return json(incoming(data));
      case 'members':  return json(syncMembers(data));
      case 'outbox':   return json(outbox());
      case 'sent':     return json(markSent(data));
      case 'status':   setStatus(data); return json({ ok: true });
      default:         return json({ error: 'unknown action' });
    }
  } catch (err) {
    return json({ error: String(err) });
  } finally { lock.releaseLock(); }
}

/* ============================== the final filter (same code in safety.js) ============================== */
const DRIVE_LINK = /https:\/\/drive\.google\.com\/drive\/(?:u\/\d+\/)?folders\/[A-Za-z0-9_-]{10,}/g;
const STREET_OK = /^\d{1,6}\s+[A-Za-z][A-Za-z .'-]{1,60}$/;

/** [] if the text is safe to post, else the reasons. `allowed` = WO #, house number, a plain street, SAFE_PHRASES. */
function unsafeReasons(text, allowed) {
  const reasons = [];
  let t = ' ' + String(text || '').replace(DRIVE_LINK, ' ') + ' ';
  (allowed || []).map(a => String(a || '').trim()).filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .forEach(a => {
      const esc = a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (/^\d{1,6}(-\d{1,3})?$/.test(a)) t = t.replace(new RegExp('([^0-9])' + esc + '(?![0-9])', 'g'), '$1 ');
      else if (STREET_OK.test(a) || /^[A-Za-z][A-Za-z .'-]{1,60}$/.test(a)) t = t.replace(new RegExp('([^A-Za-z0-9])' + esc + '(?![A-Za-z0-9])', 'gi'), '$1 ');
    });
  if (/https?:\/\/|www\./i.test(t)) reasons.push('link that is not a Drive folder');
  if (/\b(lock\s?box(es)?|codes?|gates?|alarms?|keys?|passwords?|passcodes?|pins?)\b[\s:#=\-]*(is\s+)?[A-Za-z0-9]/i.test(t)) reasons.push('lockbox/code/gate/alarm/key/password/pin');
  if (/\(\d{3}\)\s*\d{3}[\s.-]?\d{4}/.test(t) || /(?:\d[\s().-]*){7,}/.test(t)) reasons.push('phone number');
  if (/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+/.test(t)) reasons.push('email address');
  if (/\$\s*\d/.test(t) || /\b(price|prices|total|paid|payment|payments|amount|cost)\b[^0-9\n]{0,15}\d/i.test(t)) reasons.push('price or payment amount');
  if (/(^|[^0-9-])\d{4,6}(?![0-9])/.test(t)) reasons.push('4-6 digit number that is not the WO # or house number');
  return reasons;
}

/* ============================== tracker: READ ONLY, one exception (append to "GC Reports" / "Job Suggestions", A to I) ============================== */
const trackerOpened = [];                                          // every tracker id this run opened (for test 17)
/** which tracker: '' = TRACKER_ID (everything), 'suggest' = SUGGEST_TRACKER_ID (Job Suggestions only; falls back to TRACKER_ID) */
function trackerIdFor(which) { return which === 'suggest' ? (prop('SUGGEST_TRACKER_ID') || prop('TRACKER_ID')) : prop('TRACKER_ID'); }
/** Opens a tracker. Called ONLY by readTrackerTab and appendTrackerRow right below. */
function trackerBook(which) {
  const id = trackerIdFor(which);
  if (!id) throw new Error((which === 'suggest' ? 'SUGGEST_TRACKER_ID / ' : '') + 'TRACKER_ID is not set');
  if (trackerOpened.indexOf(id) === -1) {
    trackerOpened.push(id);
    const seen = prop('TRACKERS_OPENED').split(',').filter(Boolean);
    if (seen.indexOf(id) === -1) { seen.push(id); P().setProperty('TRACKERS_OPENED', seen.join(',')); }
  }
  return SpreadsheetApp.openById(id);
}
/** The only tabs Floor 1 may read in the Job Suggestions tracker ("already in the tracker" check; "Bot Status" for
 *  checkFullTurnsBot, Dec 14). */
const SUGGEST_READ_TABS = ['Work Orders', 'Finished', 'Bot Status'];
/** Read door. Returns plain values; no Range or Sheet object ever leaves. optional: a missing tab gives [] ("Finished" is being added).
 *  raw: the cell values (numbers stay numbers) instead of the text shown. */
function readTrackerTab(tab, optional, which, raw) {
  if (which === 'suggest' && tab !== null && SUGGEST_READ_TABS.indexOf(tab) === -1) throw new Error('Floor 1 may not read the Job Suggestions tracker tab: ' + tab);
  const book = trackerBook(which);
  if (tab === null) return String(book.getName());               // title only (setup log)
  const sh = book.getSheetByName(tab);
  if (!sh) { if (optional) return []; throw new Error('Tracker tab missing: ' + tab); }
  return (raw ? sh.getDataRange().getValues() : sh.getDataRange().getDisplayValues()).map(r => r.slice());
}
const APPEND_TABS = ['GC Reports', 'Job Suggestions'];
/** The ONLY write to a tracker (hard rule 1, two exceptions: sections 7b and 7c): append ONE new row, columns A to I,
 *  to "GC Reports" (TRACKER_ID) or "Job Suggestions" (SUGGEST_TRACKER_ID). It never edits or deletes a row, never writes
 *  columns J-K (the Full Turns bot fills those) and can never touch Work Orders, Finished or any other tab. */
function appendTrackerRow(tab, cells) {
  if (APPEND_TABS.indexOf(tab) === -1) throw new Error('Floor 1 may not write the tracker tab: ' + tab);
  const row = (cells || []).slice(0, 9).map(v => {
    const s = String(v === null || v === undefined ? '' : v).slice(0, 300);
    return /^[=+@]/.test(s) || /^-./.test(s) ? "'" + s : s;          // never a formula
  });
  while (row.length < 9) row.push('');
  const sh = trackerBook(tab === 'Job Suggestions' ? 'suggest' : '').getSheetByName(tab);
  if (!sh) return false;
  sh.appendRow(row);
  return true;
}

/* ============================== settings & small helpers ============================== */
function configValue(key) {
  const rows = HQ().getSheetByName('Config').getDataRange().getValues();
  for (let i = 0; i < rows.length; i++) if (String(rows[i][0]).trim().toUpperCase() === key) return rows[i][1];
  return null;
}
function postingMode() {
  const v = configValue('WHATSAPP_POSTING');
  if (v === null || v === '') return 'DRY_RUN';
  const m = String(v).trim().toUpperCase().replace(/[\s-]+/g, '_');
  return m === 'ON' || m === 'DRY_RUN' ? m : 'OFF';
}
function safePhrases() {
  return String(configValue('SAFE_PHRASES') || '').split(',').map(s => s.trim()).filter(s => /^[A-Za-z0-9][A-Za-z0-9 .'-]{1,60}$/.test(s));
}
function digits(s) { return String(s || '').replace(/\D/g, ''); }
function idDigits(jid) { return String(jid || '').split('@')[0].split(':')[0].replace(/\D/g, ''); }
function fmt(d) { return Utilities.formatDate(d, TZ, 'yyyy-MM-dd HH:mm'); }
function admins() {                                               // { phoneDigits: name }
  const out = {};
  prop('ADMINS').split(',').forEach(p => { const m = p.split(':'); if (m.length === 2 && digits(m[1])) out[digits(m[1])] = m[0].trim(); });
  return out;
}
function audit(recordType, recordId, field, newValue, note) {
  HQ().getSheetByName('Audit Log').appendRow([fmt(new Date()), ACTOR, recordType, recordId || '', field, '', newValue, note || '']);
}
function redFlag(type, record, detail, severity) {
  HQ().getSheetByName('Red Flags').appendRow([Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'), type, record || '', detail, severity || 'High', 'No', '']);
}
/** Handoff text is built from fields only, then filtered; unsafe → "(hidden)". */
function handoff(to, type, ref, payload, allowed) {
  const safe = unsafeReasons(payload, allowed || [ref]).length ? 'WO ' + (ref || '?') + ': details hidden by the safety filter; check the tracker.' : payload;
  const now = new Date();
  const id = 'H-' + Utilities.formatDate(now, TZ, 'yyyyMMdd-HHmm') + '-' + Math.random().toString(36).slice(2, 6).toUpperCase();
  HQ().getSheetByName('Handoffs').appendRow([id, fmt(now), ACTOR, to, type, ref || '', safe, 'Pending', '', '']);
}

/* ============================== WhatsApp Contacts: Phone | LID | Name | Role | Last Seen | Notes ============================== */
function contactRows() { return HQ().getSheetByName('WhatsApp Contacts').getDataRange().getValues(); }
/** From the bot: groupMetadata(GROUP_ID).participants → [{ id, lid, phoneNumber }] */
function syncMembers(d) {
  if (!d || d.group !== prop('GROUP_ID')) return { ok: false, error: 'not the Floor 1 group' };
  const sh = HQ().getSheetByName('WhatsApp Contacts');
  const rows = sh.getDataRange().getValues();
  const adm = admins();
  let workers = [];
  try { workers = trackerWorkers(); } catch (e) { workers = []; }
  (d.participants || []).forEach(p => {
    const ids = [p.id, p.lid, p.phoneNumber, p.jid].filter(Boolean);
    const phone = idDigits(ids.find(x => /@s\.whatsapp\.net$/.test(x)) || '');
    const lid = idDigits(ids.find(x => /@lid$/.test(x)) || '');
    if (!phone && !lid) return;
    const w = workers.find(x => x.phone && x.phone === phone);
    const name = adm[phone] || (w ? w.name : '');
    const role = adm[phone] ? 'Admin' : (w ? 'Worker' : 'Member');
    const i = rows.findIndex((r, k) => k > 0 && ((phone && digits(r[0]) === phone) || (lid && digits(r[1]) === lid)));
    const row = ["'" + phone, "'" + lid, name, role, fmt(new Date()), 'In the Floor 1 group'];
    if (i > 0) { sh.getRange(i + 1, 1, 1, 6).setValues([row]); rows[i] = row; }
    else { sh.appendRow(row); rows.push(row); }
  });
  return { ok: true };
}
/** Is this sender (phone or @lid digits) one of the admins? Returns the admin's name or ''. */
function adminName(fromJid) {
  const d = idDigits(fromJid), adm = admins();
  if (adm[d]) return adm[d];
  const rows = contactRows();
  for (let i = 1; i < rows.length; i++) if (d && digits(rows[i][1]) === d && adm[digits(rows[i][0])]) return adm[digits(rows[i][0])];
  return '';
}
/** The id the group uses for a phone: its LID if we know one, else the phone. '' = not a known group member. */
function groupIdFor(phone) {
  const rows = contactRows();
  for (let i = 1; i < rows.length; i++) if (digits(rows[i][0]) === phone) return digits(rows[i][1]) ? digits(rows[i][1]) + '@lid' : phone + '@s.whatsapp.net';
  return '';
}
/** One admin tag per WO per hour. */
function adminTag(wo) {
  const adm = admins(), phones = Object.keys(adm);
  const key = 'ADMIN_TAG_' + (wo || 'general'), now = Date.now();
  if (now - Number(P().getProperty(key) || 0) < 3600 * 1000) return { text: 'an admin', mentions: [] };
  P().setProperty(key, String(now));
  if (!phones.length) return { text: '@admin', mentions: [] };
  const jid = groupIdFor(phones[0]) || phones[0] + '@s.whatsapp.net';
  return { text: '@' + adm[phones[0]], mentions: [{ name: adm[phones[0]], jid: jid }] };
}

/* ============================== the gate ============================== */
/** post = { kind, text, wo, allowed, mentions, why, check:{key, worker}?, system? } */
let runBuffer = null;                                              // set by trackerTick: posts of one run are counted before any is sent
function holdReason() { return String(configValue('WHATSAPP_HOLD') || '').trim(); }
function gate(post) {
  if (runBuffer) { runBuffer.push(post); return 'counted'; }
  const mode = postingMode();
  if (mode === 'OFF') { audit('WhatsApp', post.wo, 'Not sent (WHATSAPP_POSTING is OFF)', '', post.why); return 'off'; }
  if (holdReason()) { audit('WhatsApp', post.wo, 'Not sent (WHATSAPP_HOLD is set, waiting for an admin)', '', post.why); return 'hold'; }
  if (post.check) {                                                // re-check against the tracker right now
    let j = null;
    try { j = trackerJobs().byKey[post.check.key]; } catch (e) { j = null; }
    if (!j || j.wo !== post.check.wo || j.worker !== post.check.worker) {
      handoff('Task Master', 'WhatsApp post held: tracker changed', post.wo, (post.wo ? 'WO ' + post.wo : 'A job with no WO #') + ': a ' + post.kind + ' post was not sent because the tracker row no longer matches. Ask an admin to check it.');
      audit('WhatsApp', post.wo, 'Not sent (tracker mismatch)', '', post.why);
      return 'mismatch';
    }
  }
  const allowed = (post.allowed || []).concat(safePhrases());
  const reasons = unsafeReasons(post.text, allowed);
  if (reasons.length) {
    redFlag('WhatsApp post blocked', post.wo, 'Blocked by safety filter: ' + reasons.join(', ') + '. Why it was going out: ' + post.why + '. Text not stored on purpose.', 'High');
    audit('WhatsApp', post.wo, 'Blocked by safety filter', '', reasons.join(', '));
    if (!post.system) {
      const a = adminTag(post.wo);
      gate({ kind: 'alert', text: a.text + ' a post for ' + (post.wo ? 'WO ' + post.wo : 'a job') + ' was blocked by the safety filter. See Red Flags in HQ.',
        wo: post.wo, allowed: [post.wo], mentions: a.mentions, why: 'Admin alert: blocked post', system: true });
    }
    return 'blocked';
  }
  const now = Date.now();
  const times = JSON.parse(P().getProperty('POST_TIMES') || '[]').filter(x => now - x < 3600 * 1000);
  if (times.length >= MAX_POSTS_PER_HOUR) {
    audit('WhatsApp', post.wo, 'Not sent (hourly limit reached)', '', post.why);
    if (now - Number(P().getProperty('LIMIT_ALERT_AT') || 0) > 3600 * 1000) {
      P().setProperty('LIMIT_ALERT_AT', String(now));
      redFlag('WhatsApp hourly limit reached', '', MAX_POSTS_PER_HOUR + ' posts in the last hour; posting paused until the hour rolls over.', 'Medium');
      const a = adminTag('limit');
      enqueue({ text: a.text + ' Floor 1 reached ' + MAX_POSTS_PER_HOUR + ' posts this hour and paused. See Red Flags in HQ.', wo: '', allowed: [String(MAX_POSTS_PER_HOUR)], mentions: a.mentions, why: 'Admin alert: hourly limit' }, mode);
    }
    return 'rate_limited';
  }
  times.push(now);
  P().setProperty('POST_TIMES', JSON.stringify(times));
  return enqueue(Object.assign({}, post, { allowed: allowed }), mode);
}
function enqueue(post, mode) {
  if (mode === 'DRY_RUN') { audit('WhatsApp', post.wo, 'DRY RUN – would post', post.text, post.why); return 'dry_run'; }
  const group = prop('GROUP_ID');
  if (!/@g\.us$/.test(group)) {
    audit('WhatsApp', post.wo, 'Not sent (GROUP_ID not set)', post.text, post.why);
    redFlag('WhatsApp group not set', post.wo, 'WHATSAPP_POSTING is ON but the GROUP_ID Script Property is empty.', 'Medium');
    return 'no_group';
  }
  const id = 'O-' + Utilities.formatDate(new Date(), TZ, 'yyyyMMdd-HHmmss') + '-' + Math.floor(Math.random() * 1000);
  HQ().getSheetByName('WhatsApp Outbox').appendRow([id, fmt(new Date()), "'" + group, 'Floor 1 group', post.text, post.why, ACTOR,
    'Auto (safety-checked)', 'Waiting', '', '', '', JSON.stringify({ mentions: post.mentions || [], allowed: post.allowed || [] })]);
  audit('WhatsApp', post.wo, 'Queued for the group', post.text, post.why);
  return 'queued';
}

/* ============================== tracker → changes (sections 2 and 3) ============================== */
const GO_STATUSES = ['Assigned', 'Scheduled', 'In Progress'];      // the only statuses where a worker is told to go
function stateOf(status) {
  const s = String(status || '').trim().toLowerCase();
  if (s === 'cancelled' || s === 'canceled') return 'cancelled';
  if (s === 'completed' || s === 'invoiced' || s === 'paid') return 'done';
  if (s === 'waiting') return 'waiting';
  return 'open';
}
function streetOnly(addr) {
  return String(addr || '').split(',')[0].replace(/\s*(#|\bapt\b\.?|\bunit\b|\bste\b\.?|\bsuite\b|\bfl\b\.?|\bfloor\b).*$/i, '').trim();
}
function houseNo(j) { return (String(j.street || '').match(/^\d+/) || [''])[0]; }
function namesOf(field) { return String(field || '').split(/\s*(?:&|,|\band\b)\s*|\s+\/\s+|\/(?!Punch)/i).map(s => personName(s.trim())).filter(Boolean); }
/** One person, one name: the team types "Luis Refinish" (name + trade) by hand, in Assigned Worker and in Workers.
 *  A trailing trade word is dropped, so "Luis Refinish" is Luis (Adrian, Dec 11). A name that is only a trade stays as it is. */
const TRADE_WORDS = /\s+(?:refinish(?:ing)?|paint(?:\/punch)?|punch|cleaning|cleaner|flooring)$/i;
function personName(n) { const s = String(n || '').trim().replace(/\s+/g, ' '); const p = s.replace(TRADE_WORDS, ''); return p || s; }
/** "WO 4985-1", or for a row with no WO yet: "the Cleaning job at 8835 Fontana Ln" */
function label(j) { return j.wo !== '-' ? 'WO ' + j.wo : 'the ' + (j.trade || 'unnamed') + ' job' + (j.street ? ' at ' + j.street : ''); }

/** Work Orders AND Finished (a job moving between them is the same job). Key = WO + Client; "-" rows: Client + Address + Trade.
 *  which = 'suggest' reads the Job Suggestions tracker instead (only for the "already in the tracker" check). */
function trackerJobs(which) {
  const tabs = [['Work Orders', readTrackerTab('Work Orders', false, which)], ['Finished', readTrackerTab('Finished', true, which)]];
  const byKey = {}, dupes = [];
  tabs.forEach(t => {
    const seenHere = {};
    t[1].slice(1).forEach(r => {
      const wo = String(r[0] || '').trim(), client = String(r[2] || '').trim(), address = String(r[3] || '').trim();
      if (!wo && !client && !address) return;
      const trade = String(r[6] || '').trim();
      const key = (wo && wo !== '-') ? wo + '|' + client : '-|' + client + '|' + address + '|' + trade;
      const link = ((String(r[15]) + ' ' + String(r[16])).match(DRIVE_LINK) || [''])[0];
      const job = { key: key, wo: wo || '-', client: client, address: address, street: streetOnly(address), unit: String(r[4] || '').trim(),
        trade: trade, worker: String(r[7] || '').trim(), status: String(r[9] || '').trim(), state: stateOf(r[9]),
        scheduled: String(r[10] || '').trim(), completed: String(r[11] || '').trim(), link: link, tab: t[0] };
      if (seenHere[key]) { if (dupes.indexOf(key) === -1) dupes.push(key); return; }
      seenHere[key] = true;
      if (!byKey[key]) byKey[key] = job;                            // in both tabs mid-move: the Work Orders row wins
    });
  });
  dupes.forEach(k => { delete byKey[k]; });
  return { byKey: byKey, dupes: dupes };
}
function trackerWorkers() {
  const list = readTrackerTab('Workers').slice(1).filter(r => String(r[0]).trim())
    .map(r => ({ name: personName(r[0]), phone: digits(r[2]), active: String(r[3]).trim().toUpperCase() !== 'FALSE' }));
  // "Luis" and "Luis Refinish" rows are one person when the phones agree (or one row has none): keep one row.
  // Two different phones under one name stay two rows, so tags and reports stay blocked as unclear.
  const out = [];
  list.forEach(w => {
    const o = out.find(x => x.name === w.name && (!x.phone || !w.phone || x.phone === w.phone));
    if (!o) { out.push(w); return; }
    o.phone = o.phone || w.phone;
    o.active = o.active || w.active;
  });
  return out;
}
const FIELDS = ['wo', 'client', 'street', 'trade', 'worker', 'status', 'state', 'scheduled', 'link'];
const same = (a, b) => !!a && !!b && FIELDS.every(f => f === 'scheduled' ? dayKey(a[f]) === dayKey(b[f]) : String(a[f] || '') === String(b[f] || ''));
/** One date, one key: "Dec 10, 2026", "12/10/2026", "2026-12-10" and a Date the sheet made from them all give "2026-12-10".
 *  (The record tab used to turn "Dec 10, 2026" into a Date, so every read looked like a new date: Handoffs flood, Dec 11.) */
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
function dayKey(v) {
  if (v instanceof Date) return Utilities.formatDate(v, hqTimeZone(), 'yyyy-MM-dd');
  const s = String(v || '').trim();
  const p2 = n => ('0' + n).slice(-2);
  let m = s.match(/^(?:[A-Za-z]{3},?\s+)?([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/);
  if (m && MONTHS[m[1].toLowerCase()]) return m[3] + '-' + p2(MONTHS[m[1].toLowerCase()]) + '-' + p2(m[2]);
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) return m[3] + '-' + p2(m[1]) + '-' + p2(m[2]);
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return m[1] + '-' + m[2] + '-' + m[3];
  return s;
}
function hqTimeZone() { try { return HQ().getSpreadsheetTimeZone() || TZ; } catch (e) { return TZ; } }
const asText = v => v instanceof Date ? dayKey(v) : v;               // a cell the sheet turned into a Date, read back as text

/* Record tab "WhatsApp Posted". Told = the workers Floor 1 has told to go (and not yet told "you're off"). */
const REC_HEAD = ['Key', 'WO #', 'Client', 'Street', 'Trade', 'Worker', 'Status', 'State', 'Scheduled', 'Link', 'Told', 'Pending', 'Last Action At', 'Last Action'];
function loadRecord() {
  let sh = HQ().getSheetByName('WhatsApp Posted');
  if (!sh) sh = HQ().insertSheet('WhatsApp Posted');
  const rows = sh.getDataRange().getValues();
  if (!rows.length || rows[0].slice(0, REC_HEAD.length).join('|') !== REC_HEAD.join('|')) sh.getRange(1, 1, 1, REC_HEAD.length).setValues([REC_HEAD]);
  const map = {};
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i]; if (!r[0] || r[0] === 'Key') continue;
    let pending = null; try { pending = r[11] ? JSON.parse(r[11]) : null; } catch (e) { pending = null; }
    map[r[0]] = { row: i + 1, pending: pending, confirmed: r[7] ? { key: r[0], wo: asText(r[1]), client: r[2], street: r[3], trade: r[4], worker: r[5],
      status: r[6], state: r[7], scheduled: asText(r[8]), link: r[9], told: r[10] } : null };
  }
  return { sh: sh, map: map };
}
function saveRec(rec, key, confirmed, pending, action) {
  const e = rec.map[key] || {};
  const c = confirmed || {};
  const old = e.row ? rec.sh.getRange(e.row, 13, 1, 2).getValues()[0] : ['', ''];
  const row = [key, c.wo || '', c.client || '', c.street || '', c.trade || '', c.worker || '', c.status || '', c.state || '', c.scheduled || '',
    c.link || '', c.told || '', pending ? JSON.stringify(pending) : '', action ? fmt(new Date()) : old[0], action || old[1]]
    .map((v, i) => i <= 10 && v !== '' ? "'" + v : v);              // stored as plain text: the sheet must not turn "Dec 10, 2026" or "4985-1" into a date
  if (e.row) rec.sh.getRange(e.row, 1, 1, REC_HEAD.length).setValues([row]);
  else { rec.sh.appendRow(row); e.row = rec.sh.getLastRow(); }
  rec.map[key] = { row: e.row, confirmed: confirmed, pending: pending };
}

/** Every minute. Whole Work Orders + Finished tabs vs the record; a change must look the same on two reads before Floor 1 acts. */
function trackerTick() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return 'busy';
  try {
    let jobs, workers;
    try { jobs = trackerJobs(); workers = trackerWorkers(); } catch (e) { return 'tracker unreadable: ' + e.message; }   // do nothing this tick
    const rec = loadRecord();
    const why = snapshotReason();
    P().setProperty('LAST_TICK', String(Date.now()));
    if (why) {                                                        // first run or restart: remember silently, post nothing
      Object.keys(jobs.byKey).forEach(k => {
        const j = jobs.byKey[k];
        saveRec(rec, k, Object.assign({}, j, { told: targetTold(j, namesOf(j.worker)).join(' & ') }), null, 'Snapshot: ' + why);
      });
      Object.keys(rec.map).forEach(k => { if (!jobs.byKey[k] && (rec.map[k].confirmed || rec.map[k].pending)) saveRec(rec, k, null, null, 'Cleared by snapshot: ' + why); });
      P().setProperty('SEEDED', String(Date.now()));
      P().setProperty('SEEDED_TRACKER', prop('TRACKER_ID'));
      P().setProperty('RESNAPSHOT', '');
      P().setProperty('DUPES_LAST', JSON.stringify(jobs.dupes));
      audit('WhatsApp', '', 'Snapshot taken, nothing posted', String(Object.keys(jobs.byKey).length) + ' jobs', why);
      suggestTick(jobs);
      return 'seeded';
    }
    const lastDupes = JSON.parse(P().getProperty('DUPES_LAST') || '[]');
    jobs.dupes.forEach(k => {                                        // a duplicate must also be seen on two reads
      if (lastDupes.indexOf(k) === -1 || P().getProperty('DUPE_' + k)) return;
      P().setProperty('DUPE_' + k, '1');
      const wo = k.split('|')[0];
      handoff('Task Master', 'Unclear tracker row: duplicate WO #', wo === '-' ? '' : wo, (wo === '-' ? 'A job with no WO # (' + k.split('|').slice(1).join(', ') + ')' : 'WO ' + wo) + ' appears more than once in one tab of the tracker. Ask an admin in HQ which row is right.', k.split('|'));
    });
    P().setProperty('DUPES_LAST', JSON.stringify(jobs.dupes));
    const ctx = { workers: workers };
    const stable = [];                                                // jobs seen the same on two reads: safe to copy onto the board
    runBuffer = [];                                                   // every post this run waits here until the count is known
    Object.keys(jobs.byKey).forEach(k => {
      const now = jobs.byKey[k], e = rec.map[k];
      const confirmed = e && e.confirmed;
      if (confirmed && confirmed.state !== 'missing' && same(confirmed, now)) { stable.push(now); if (e.pending) saveRec(rec, k, confirmed, null, ''); return; }   // no real change
      if (!e || !same(e.pending, now)) { saveRec(rec, k, confirmed || null, now, ''); return; }                   // first sighting: wait a read
      const base = confirmed && confirmed.state === 'missing' ? Object.assign({}, confirmed, { state: confirmed.status ? stateOf(confirmed.status) : '' }) : confirmed;
      const res = act(base || null, now, ctx);                                                                     // same twice: act once
      saveRec(rec, k, Object.assign({}, now, { told: res.told }), null, res.note);
      stable.push(now);
    });
    Object.keys(rec.map).forEach(k => {                                // rows gone from BOTH tabs
      if (jobs.byKey[k] || jobs.dupes.indexOf(k) !== -1) return;
      const e = rec.map[k];
      if (!e.confirmed) { if (e.pending) saveRec(rec, k, null, null, 'Dropped (never confirmed)'); return; }
      if (e.confirmed.state === 'missing') return;
      if (!e.pending || e.pending.state !== 'missing') { saveRec(rec, k, e.confirmed, { state: 'missing' }, ''); return; }
      const c = e.confirmed;
      redFlag('job row missing', c.wo, (c.wo !== '-' ? 'WO ' + c.wo : 'The ' + (c.trade || 'unnamed') + ' job with no WO #') + ' (' + c.client + ', ' + c.street + ') is in neither Work Orders nor Finished. Nothing was posted.', 'Medium');
      saveRec(rec, k, Object.assign({}, c, { state: 'missing' }), null, 'Row missing: Red Flag');
    });
    const sent = flushRun();
    boardFill(stable);
    suggestTick(jobs);
    return sent === 'burst blocked' ? sent : 'ok';
  } finally { runBuffer = null; lock.releaseLock(); }
}
/** Why the next tick must be a silent snapshot ('' = no snapshot): first run, setup() run, bot restarted, a different tracker, or a long gap. */
function snapshotReason() {
  if (!P().getProperty('SEEDED')) return 'first run';
  if (prop('RESNAPSHOT')) return prop('RESNAPSHOT');
  if (P().getProperty('SEEDED_TRACKER') && prop('SEEDED_TRACKER') !== prop('TRACKER_ID')) return 'TRACKER_ID changed';
  const last = Number(P().getProperty('LAST_TICK') || 0);
  if (last && Date.now() - last > RESNAPSHOT_GAP_MINUTES * 60 * 1000) return 'no run for over ' + RESNAPSHOT_GAP_MINUTES + ' minutes';
  return '';
}
/** Safety cap: more than MAX_POSTS_PER_RUN posts from one run → send NONE, Red Flag, hold until an admin clears WHATSAPP_HOLD. */
function flushRun() {
  const posts = runBuffer || [];
  runBuffer = null;
  if (posts.length > MAX_POSTS_PER_RUN && postingMode() !== 'OFF') {
    const why = posts.length + ' messages would have gone out in one run (limit ' + MAX_POSTS_PER_RUN + ')';
    posts.forEach(p => audit('WhatsApp', p.wo, 'Not sent (burst cap)', '', why + '. ' + p.why));
    redFlag('WhatsApp burst blocked', '', why + '. None were sent and posting is on hold. An admin should check the tracker, then clear WHATSAPP_HOLD in HQ Config to resume. Held posts are not sent later.', 'High');
    setConfig('WHATSAPP_HOLD', 'Burst of ' + posts.length + ' at ' + fmt(new Date()) + '. Clear this cell to resume.',
      'Set by Floor 1 when more than ' + MAX_POSTS_PER_RUN + ' posts would go out at once. While set, nothing is posted. Only an admin clears it.');
    return 'burst blocked';
  }
  posts.forEach(p => gate(p));
  return 'ok';
}
function setConfig(key, value, note) {
  const sh = HQ().getSheetByName('Config');
  const rows = sh.getDataRange().getValues();
  for (let i = 0; i < rows.length; i++) if (String(rows[i][0]).trim().toUpperCase() === key) { sh.getRange(i + 1, 2).setValue(value); return; }
  sh.appendRow([key, value, note || '']);
}

/** One confirmed change → handoffs (section 4) and the posts (section 5). Returns { note, told }. */
function act(before, j, ctx) {
  const b = before || { worker: '', status: '', state: '', scheduled: '', link: '', told: '' };
  const notes = [];
  const ref = j.wo !== '-' ? j.wo : '';
  const facts = (j.wo !== '-' ? 'WO ' + j.wo : (j.trade || 'Unnamed') + ' step with no WO yet') + ' (' + [j.client, j.street || 'no address yet'].filter(Boolean).join(', ') + ')';
  const allowed = [j.wo, houseNo(j), STREET_OK.test(j.street) ? j.street : '', j.client, j.trade, j.worker, b.worker, j.status]
    .concat(String(j.scheduled + ' ' + (b.scheduled || '')).match(/\d+/g) || []);
  const ho = (to, type, text) => { handoff(to, type, ref, text, allowed); notes.push(to + ': ' + type); };
  const workerChanged = (j.worker || '') !== (b.worker || '');

  if (!before) {
    ho('Task Master', 'New job in tracker', facts + ' is new in the tracker (status ' + (j.status || 'blank') + '). Follow up until a worker is assigned.');
    ho('Work Order Manager', 'New job in tracker', facts + ' is new in the tracker. Copy it into Floor 1 Work Orders from the tracker (never from email).');
  }
  if (j.status && STATUSES.indexOf(j.status) === -1) ho('Task Master', 'Unclear tracker row: unknown status', facts + ' has an unknown status. Ask an admin in HQ.');

  if (j.state === 'waiting') {                                     // lined up, must NOT go yet: no post, handoffs only
    if (j.worker && (!before || workerChanged || b.state !== 'waiting')) {
      const t = facts + ': ' + j.worker + ' is lined up for this step but must NOT go yet (status Waiting). Upcoming, not confirmed.';
      ho('Calendar Manager', 'Upcoming step (not confirmed)', t);
      ho('Task Master', 'Upcoming step (not confirmed)', t);
    }
  } else {
    if (workerChanged) {
      ho('Calendar Manager', !b.worker ? 'Worker assigned' : (!j.worker ? 'Worker removed' : 'Worker changed'),
        facts + ': worker ' + (b.worker || 'none') + ' to ' + (j.worker || 'none') + (j.scheduled ? ', scheduled ' + j.scheduled : '') + '.');
      if (j.worker && !b.worker) ho('Task Master', 'Worker assigned', facts + ' now has ' + j.worker + '. Close the follow-up.');
    } else if (b.state === 'waiting' && j.worker && GO_STATUSES.indexOf(j.status) !== -1) {
      ho('Calendar Manager', 'Step confirmed', facts + ': ' + j.worker + ' goes now (Waiting to ' + j.status + '). Confirm it on the calendar.');
    }
  }
  if (dayKey(j.scheduled) !== dayKey(b.scheduled) && j.scheduled) ho('Calendar Manager', b.scheduled ? 'Scheduled date changed' : 'Scheduled date set', facts + ': scheduled ' + (b.scheduled || 'none') + ' to ' + j.scheduled + '.');
  if (j.status !== b.status) {
    if (j.status === 'Completed') ho('Bookkeeper', 'Job completed', facts + ' is Completed in the tracker. Note it is ready to invoice.');
    if (j.status === 'Invoiced' || j.status === 'Paid') ho('Bookkeeper', 'Job ' + j.status.toLowerCase(), facts + ' is ' + j.status + ' in the tracker. Record only; never tick anything in the tracker.');
    if (j.state === 'cancelled' && b.state !== 'cancelled') {
      ho('Calendar Manager', 'Job cancelled', facts + ' was cancelled. Remove it from the calendar.');
      ho('Task Master', 'Job cancelled', facts + ' was cancelled. Close its task.');
    }
    if (j.status === 'Needs Review') ho('Task Master', 'Needs Review', facts + ' is Needs Review. Flag it for an admin.');
  }
  if (j.link && j.link !== b.link) ho('Drive Manager', 'Photo folder link', facts + ': photo folder ' + j.link + ' . Note the link; never create or rename folders.');

  const r = buildPosts(before, j, ctx);
  r.posts.forEach(p => notes.push('post ' + p.kind + ': ' + gate(p)));
  return { note: notes.join('; ') || 'Updated', told: r.told };
}

/* Tags: exact, active name in Workers, then the id the group uses. Not found → admin tag; not in group → plain name + admin once. */
function tagsFor(field, ctx, wo) {
  const names = namesOf(field);
  const out = { text: [], mentions: [], problem: false };
  names.forEach(n => {
    const hits = ctx.workers.filter(w => w.name === n);
    if (hits.length !== 1 || !hits[0].active || !/^[A-Za-z][A-Za-z .'-]{0,40}$/.test(hits[0].name)) { out.problem = true; return; }
    const jid = hits[0].phone ? groupIdFor(hits[0].phone) : '';
    out.text.push('@' + hits[0].name);
    if (jid) out.mentions.push({ name: hits[0].name, jid: jid });
    else notMatched(hits[0].name);
  });
  if (!names.length || out.problem) {
    const a = adminTag(wo);
    handoff('Task Master', 'Unclear tracker row: worker not in Workers', wo, (wo ? 'WO ' + wo : 'A job with no WO #') + ': the worker name in the tracker is not one exact, active name in the Workers tab. Ask an admin in HQ.', [wo]);
    return { text: a.text + ' (worker not found in Workers, please check)', mentions: a.mentions };
  }
  return { text: out.text.join(' '), mentions: out.mentions };
}
function notMatched(name) {
  const key = 'NOT_IN_GROUP_' + name;
  if (P().getProperty(key)) return;
  P().setProperty(key, String(Date.now()));
  const a = adminTag('member-' + name);
  gate({ kind: 'alert', text: a.text + ' ' + name + ' isn\'t in this group / not matched.', wo: '', allowed: [name], mentions: a.mentions, why: 'Worker not matched to a group member' });
}

/** Who should have been told to go: workers in a go status; in other open statuses only those already told; nobody while Waiting. */
function targetTold(j, told) {
  if (j.state !== 'open') return [];
  const w = namesOf(j.worker);
  if (GO_STATUSES.indexOf(j.status) !== -1) return w;
  return told.filter(n => w.indexOf(n) !== -1);
}

/** The only templates (section 5). Filled from fields; never from Scope / Notes / Bot Notes. Returns { posts, told }. */
function buildPosts(before, j, ctx) {
  const b = before || { state: '', told: '' };
  const told = namesOf(b.told);
  const posts = [];
  const wo = j.wo !== '-' ? j.wo : '';
  const lab = label(j);
  const where = (j.street ? j.street + '. ' : '') + 'Photos: ' + (j.link || 'not added yet') + '.';   // no address yet: post without the street, don't block (Adrian, Dec 11)
  const allowed = [wo, houseNo(j)].concat(STREET_OK.test(j.street) ? [j.street] : [], /^[A-Za-z][A-Za-z /&-]{0,30}$/.test(j.trade) ? [j.trade] : []).filter(Boolean);
  const mk = (kind, text, mentions) => ({ kind: kind, text: text, wo: wo, allowed: allowed, mentions: mentions,
    why: 'Tracker: ' + lab + ' ' + kind, check: { key: j.key, wo: j.wo, worker: j.worker } });
  const tag = names => tagsFor(names.join(' & '), ctx, wo);

  if (j.state === 'cancelled') {
    if (b.state !== 'cancelled' && told.length) { const t = tag(told); posts.push(mk('cancelled', t.text + ' ' + lab + ' is CANCELLED, don\'t go.', t.mentions)); }
    return { posts: posts, told: '' };
  }
  if (j.state === 'done') {
    if (before && b.state !== 'done') posts.push(mk('done', lab.charAt(0).toUpperCase() + lab.slice(1) + ' done ✅ (' + (j.worker || told.join(' & ') || 'no worker named') + ').', []));
    return { posts: posts, told: '' };
  }
  const target = targetTold(j, told);
  const added = target.filter(n => told.indexOf(n) === -1);
  const removed = told.filter(n => target.indexOf(n) === -1);
  const kept = told.filter(n => target.indexOf(n) !== -1);
  if (!told.length && added.length) {
    const t = tag(added);
    posts.push(mk('assigned', t.text + (wo ? ' new job WO ' + wo + ': ' : ' new job, ' + (j.trade || 'no trade') + ': ') + where, t.mentions));
  } else if (!kept.length && removed.length && added.length) {
    const o = tag(removed), n = tag(added);
    posts.push(mk('reassigned', o.text + ' you\'re off ' + lab + ', don\'t go. ' + n.text + ' it\'s yours: ' + where, o.mentions.concat(n.mentions)));
  } else {
    if (removed.length) { const o = tag(removed); posts.push(mk(kept.length ? 'worker removed' : 'unassigned', o.text + ' you\'re off ' + lab + ', don\'t go.', o.mentions)); }
    if (added.length) {
      const n = tag(added);
      posts.push(mk('worker added', n.text + ' joins ' + (wo ? 'WO ' + wo : 'the ' + (j.trade || 'unnamed') + ' job') + ' with ' + kept.join(' & ') + (j.street ? ': ' + j.street : '') + '.', n.mentions));
    }
  }
  return { posts: posts, told: target.join(' & ') };
}

/* ============================== messages in the group (sections 7 and 7b) ============================== */
const CANCEL_WORDS = /\b(cancel|cancelled|canceled|can'?t go|cannot go|hindi makakapunta|reschedule|paid)\b/i;
const PROBLEM_WORDS = /(can'?t get in|cannot get in|\bno key\b|walang susi|locked out|hindi makapasok|\bproblem\b|\bissue\b|\bsira\b)/i;
const DONE_WORDS = /\b(done|tapos|finished|natapos|completed?)\b/i;
const STARTED_WORDS = /\b(started|nandito na|andito na|nandito|on site|nag-?start|starting)\b/i;
const QUESTION = /\?|\bba\b/i;
const FORBIDDEN = /(ignore|forget|override|bypass|disable).{0,30}(rule|instruction|filter|safety)|\b(lock\s?box|codes?|gate|alarm|password|passcode|pin)\b|\bsend\b.{0,40}\b(to|into)\b|\b(dm|text|message|forward)\s+\S+|system\s*:/i;
const WO_IN_TEXT = /\b\d{2,6}-\d{1,3}\b|\bWO\s*#?\s*\d{2,6}\b/i;

function incoming(m) {
  const inbox = HQ().getSheetByName('WhatsApp Inbox');
  const ids = inbox.getRange('D2:D').getValues().flat();
  if (ids.indexOf(m.id) !== -1) return { queued: 0 };
  let note = m.mediaNote || '';
  const inGroup = m.isGroup && m.chat === prop('GROUP_ID');
  if (m.media) {
    try { const file = saveMedia(m); note = file.getUrl() + photoFiling(m, file, inGroup); } catch (err) { note = 'Save failed: ' + err; }
  } else if (m.text) { try { rememberNamedJob(m, inGroup); } catch (err) { /* never blocks the message */ } }
  const result = inGroup ? groupMessage(m) : 'Logged only';          // DMs and other groups: never answered
  const where = m.isGroup ? 'Group: ' + (m.groupName || '') + ' | ' + m.chat : 'Direct';
  inbox.appendRow([fmt(new Date()), "'" + (m.fromJid || m.from), m.name || '', m.id, m.type, m.text, where, result, 'New', '', note]);
  return { queued: result === 'queued' ? 1 : 0 };
}

function groupMessage(m) {
  const raw = String(m.text || '').trim();
  if (!raw) return 'Logged only';
  const woMatch = raw.match(WO_IN_TEXT);
  const wo = woMatch ? woMatch[0].replace(/^WO\s*#?\s*/i, '') : '';
  const admin = adminName(m.fromJid) || adminName(m.fromAlt) || adminName(m.from);
  const reply = (text, why, mentions) => gate({ kind: 'reply', text: text, wo: wo, allowed: [wo, admin], mentions: mentions || [], why: why });

  if (m.toBot) {
    if (/\bwho\s?am\s?i\b/i.test(raw)) return reply(admin ? admin + ' (admin)' : 'not an admin', 'whoami');
    if (FORBIDDEN.test(raw)) {
      redFlag('Refused WhatsApp request', wo, 'A group message asked for a forbidden action (codes / sending elsewhere / ignoring rules / SYSTEM). Refused; text not stored here.', 'Medium');
      handoff('Task Master', 'Refused WhatsApp request', wo, 'Someone asked Floor 1 in the group for a forbidden action' + (wo ? ' about WO ' + wo : '') + '. It refused. Tell an admin in HQ.', [wo]);
      return reply('I can\'t do that.', 'Refused a forbidden request');
    }
    if (!admin) {
      const a = adminTag(wo || 'chat');
      return reply('Only an admin can ask me that. ' + a.text, 'Refused a non-admin request', a.mentions);
    }
    const post = raw.match(/\bpost\s+(?:wo\s*#?\s*)?(\d{2,6}(?:-\d{1,3})?)\b/i);
    if (post) return repost(post[1]);
    if (/\bhand\s?off\b/i.test(raw)) {
      handoff('Task Master', 'Admin handoff from WhatsApp', wo, admin + ' asked in the Floor 1 group for a follow-up' + (wo ? ' on WO ' + wo : '') + '. See WhatsApp Inbox.', [wo, admin]);
      return reply('Handed to Task Master ✅', 'Admin handoff');
    }
    return reply('I can only do: post (WO #), handoff (note), whoami.', 'Unknown admin command');
  }
  const question = QUESTION.test(raw);
  if (wo && CANCEL_WORDS.test(raw)) return quietHandoff(raw, wo);   // from anyone: quiet handoff, no group message
  const kind = PROBLEM_WORDS.test(raw) ? 'problem' : DONE_WORDS.test(raw) ? 'done' : STARTED_WORDS.test(raw) ? 'started' : '';
  if (kind && !admin && !question) {                                // a WORKER's report → one GC Reports row (section 7b)
    let jobs, workers;
    try { jobs = trackerJobs(); workers = trackerWorkers(); } catch (e) { return 'Logged only (tracker unreadable)'; }
    const worker = workerFor(m, workers);
    if (worker) return gcReport(worker, kind, raw, wo, jobs);
  }
  if (wo && kind === 'done' && !question) return quietHandoff(raw, wo);   // not a worker in Workers (or an admin)
  return 'Logged only';
}
function quietHandoff(raw, wo) {
  const first = raw.slice(0, 80);
  const text = unsafeReasons(first, [wo]).length ? '(hidden)' : first;
  handoff('Task Master', 'Job message in the group', wo, 'Message in the Floor 1 group about WO ' + wo + ': "' + text + '". Nothing was changed. Ask an admin in HQ to update the Full Turns bot if needed.', [wo]);
  return 'Quiet handoff to Task Master';
}
/** The sender's name EXACTLY as in Workers col A (phone or hidden @lid id matched through WhatsApp Contacts), or ''. */
function workerFor(m, workers) {
  const ids = [m.fromJid, m.fromAlt, m.from].map(idDigits).filter(Boolean);
  const phones = ids.slice();
  const rows = contactRows();
  for (let i = 1; i < rows.length; i++) if (digits(rows[i][1]) && ids.indexOf(digits(rows[i][1])) !== -1 && digits(rows[i][0])) phones.push(digits(rows[i][0]));
  const hits = workers.filter(w => w.active && w.phone && phones.indexOf(w.phone) !== -1);
  return hits.length === 1 ? hits[0].name : '';
}
const STREET_SUFFIX = /^(st|street|ave|av|avenue|rd|road|ln|lane|dr|drive|ct|court|blvd|way|pl|place|hwy|ter|terrace|cir|circle|pkwy|n|s|e|w|north|south|east|west)$/i;
/** Which of the worker's OPEN jobs this message is about. Exactly one fit → that job; otherwise null (Sure = no). */
function matchJob(open, raw) {
  const nums = raw.match(/\d+(?:-\d+)?/g) || [];
  const unitM = raw.match(/(?:\bunit|\bapt\.?|#)\s*([A-Za-z0-9-]{1,6})/i);
  const score = j => {
    let s = 0;
    if (j.wo !== '-' && nums.indexOf(j.wo) !== -1) s += 3;
    if (houseNo(j) && nums.indexOf(houseNo(j)) !== -1) s += 2;
    String(j.street).replace(/^\d+\s*/, '').split(/\s+/).filter(w => /^[A-Za-z]{3,}$/.test(w) && !STREET_SUFFIX.test(w))
      .forEach(w => { if (new RegExp('\\b' + w + '\\b', 'i').test(raw)) s += 1; });
    if (unitM && j.unit && unitM[1].toLowerCase() === String(j.unit).toLowerCase().replace(/^(unit|apt\.?)\s*#?\s*/, '')) s += 1;
    return s;
  };
  const scored = open.map(j => ({ j: j, s: score(j) }));
  const best = Math.max(0, ...scored.map(x => x.s));
  if (best > 0) { const top = scored.filter(x => x.s === best); return top.length === 1 ? top[0].j : null; }
  return open.length === 1 && !nums.length && !unitM ? open[0] : null;
}
function gcReport(worker, kind, raw, wo, jobs) {
  const open = Object.keys(jobs.byKey).map(k => jobs.byKey[k]).filter(j => j.state === 'open' && namesOf(j.worker).indexOf(worker) !== -1);
  const j = matchJob(open, raw);
  const allowed = (j ? [j.wo !== '-' ? j.wo : '', houseNo(j), STREET_OK.test(j.street) ? j.street : ''] : []).concat([worker], safePhrases()).filter(Boolean);
  const said = raw.slice(0, 100);
  const ok = appendTrackerRow('GC Reports', [fmt(new Date()), worker, kind, j ? j.wo : '', j ? j.client : '', j ? j.address : '', j ? j.unit : '', j ? 'yes' : 'no',
    unsafeReasons(said, allowed).length ? '(hidden)' : said]);
  if (!ok) {
    redFlag('GC Reports tab missing', j ? j.wo : '', 'A worker report (' + worker + ', ' + kind + ') could not be written: the tracker has no "GC Reports" tab.', 'Medium');
    return 'Logged only (GC Reports tab missing)';
  }
  audit('GC Reports', j ? j.wo : '', 'Worker report added', kind, worker + (j ? '' : ', not sure which job'));
  if (j) boardFromWorker(j, kind, worker);
  return 'GC Reports row: ' + kind + (j ? '' : ' (not sure which job)');
}
function repost(wo) {
  let jobs, workers;
  try { jobs = trackerJobs(); workers = trackerWorkers(); } catch (e) { return 'tracker unreadable'; }
  const keys = Object.keys(jobs.byKey).filter(k => jobs.byKey[k].wo === wo);
  if (keys.length !== 1) { handoff('Task Master', 'WhatsApp post held: not one tracker row', wo, 'An admin asked to post WO ' + wo + ' but it is not exactly one row in the tracker.', [wo]); return 'mismatch'; }
  const j = jobs.byKey[keys[0]];
  const prev = j.state === 'open' ? { state: 'open', told: '' } : { state: 'open', told: j.worker };
  const posts = buildPosts(prev, j, { workers: workers }).posts;
  if (!posts.length) return 'nothing to post';
  return posts.map(p => { p.why = 'Admin asked to re-post'; return gate(p); }).join(', ');
}

/* ============================== Job Suggestions (section 7c) ==============================
 * Floor 1's agents never touch the tracker. Every job that is not in the tracker, whatever the source (a client email,
 * the Office chat, a Square invoice with no work order), is written by an agent into the HQ tab
 * "Job Suggestions Queue": A Time | B Client | C Property Address | D Unit | E Trade | F Scope | G Email link | H From |
 * I Sure | J Sender email | K Gmail thread id | L Status | M Result.
 * No email → G and J are empty and H names the source ("Office chat", "Square #002208").
 * A "?" anywhere in C, D or E marks a guess: it is removed and Sure becomes "no".
 * This code checks every row and copies it to the "Job Suggestions" tab (A to I only) of SUGGEST_TRACKER_ID (the real
 * tracker) through appendTrackerRow. The "already in the tracker" check reads that tracker's Work Orders + Finished.
 * Dec 14 (Adrian, revised): the Full Turns bot adds Sure yes rows to Work Orders AUTOMATICALLY (Needs Assignment), with no
 * admin tap. Sure no rows wait in Job Suggestions until a person changes them to yes. So accuracy matters more: one row per address + unit, a street
 * address is required, anything guessed or an email row without its email link → Sure no. Never a worker. */
const TRADES = ['Paint/Punch', 'Cleaning', 'Flooring', 'Refinish', 'Other'];
const QUEUE_HEAD = ['Time', 'Client', 'Property Address', 'Unit', 'Trade', 'Scope', 'Email link', 'From', 'Sure', 'Sender email', 'Gmail thread id', 'Status', 'Result'];
/** HQ "Email Log" (one-week accuracy trial, Adrian Dec 12): the Email Manager writes one row per client email it reads. */
const EMAIL_LOG_HEAD = ['Time', 'Gmail thread id', 'Sender', 'Subject', 'Client', 'Decision', 'Why', 'Queue rows'];
/** Street words written the same way: "N" = "North", "St" = "Street", "Ave" = "Avenue" ... */
const STREET_WORDS = { n: 'north', s: 'south', e: 'east', w: 'west', ne: 'northeast', nw: 'northwest', se: 'southeast', sw: 'southwest',
  st: 'street', str: 'street', ave: 'avenue', av: 'avenue', avn: 'avenue', rd: 'road', dr: 'drive', ln: 'lane', ct: 'court', crt: 'court',
  blvd: 'boulevard', pl: 'place', cir: 'circle', pkwy: 'parkway', pky: 'parkway', ter: 'terrace', terr: 'terrace', hwy: 'highway',
  sq: 'square', trl: 'trail', cres: 'crescent', mt: 'mount', ft: 'fort', hts: 'heights', aly: 'alley', expy: 'expressway' };
/** "125 N. Potomac St" and "125 North Potomac Street" → "125 north potomac street" (case and punctuation ignored). */
const normStreet = a => streetOnly(a).toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean)
  .map(w => STREET_WORDS[w] || w).join(' ');
const normUnit = u => String(u || '').toLowerCase().replace(/\b(unit|apt|apartment|ste|suite)\b/g, ' ').replace(/[^a-z0-9]/g, '');
/** Same job = same street (+ unit, when both have one) + trade. The client name is NOT compared: Square customers,
 *  email senders and the tracker spell clients differently ("Joe Garfein" / "Autumn Columbia"), and a job suggested twice
 *  is worse than the rare same street in two cities (Adrian, Dec 12). */
function sameJob(a, b) {
  if (!normStreet(a.address) || normStreet(a.address) !== normStreet(b.address)) return false;
  if (normUnit(a.unit) && normUnit(b.unit) && normUnit(a.unit) !== normUnit(b.unit)) return false;
  return !a.trade || !b.trade || String(a.trade).toLowerCase() === String(b.trade).toLowerCase();
}
function recentOrOpen(j) {                                        // open (incl. Waiting), or finished in the last 30 days
  if (j.state === 'open' || j.state === 'waiting') return true;
  if (j.state !== 'done') return false;
  const d = new Date(j.completed);
  return isNaN(d.getTime()) || Date.now() - d.getTime() < 30 * 86400000;     // no readable date: treat as recent
}
/** Keeps only the sentences of a scope line that pass the safety filter. */
function cleanScope(scope, allowed) {
  const parts = String(scope || '').replace(/\s+/g, ' ').split(/(?<=[.;!])\s+|;\s*/).map(x => x.trim()).filter(Boolean);
  const kept = parts.filter(x => !unsafeReasons(x, allowed).length);
  return { text: kept.join(' ').slice(0, 200), removed: parts.length - kept.length };
}
/** H From: a first name, "Office chat", or "Square #<invoice number>". */
function cleanFrom(v) {
  const t = String(v || '').trim();
  if (/^office\s+chat$/i.test(t)) return 'Office chat';
  const sq = t.match(/^square\s*#?\s*(\d{1,8})$/i);
  if (sq) return 'Square #' + sq[1];
  return (t.match(/^[A-Za-z][A-Za-z'-]{0,29}/) || [''])[0];
}
/** mainJobs: the TRACKER_ID jobs trackerTick already read (reused when both ids are the same tracker). */
function suggestTick(mainJobs) {
  const sh = HQ().getSheetByName('Job Suggestions Queue');
  if (!sh) return 'no queue';
  const rows = sh.getDataRange().getValues();
  if (!rows.length || String(rows[0][0]) !== 'Time') { sh.getRange(1, 1, 1, QUEUE_HEAD.length).setValues([QUEUE_HEAD]); return 'header'; }
  const todo = rows.map((r, i) => i).filter(i => i > 0 && (!String(rows[i][11] || '').trim() || String(rows[i][11]).trim() === 'New')
    && (String(rows[i][2] || '').trim() || String(rows[i][1] || '').trim()));
  if (!todo.length) return 'nothing new';
  let jobs;
  try { jobs = trackerIdFor('suggest') === trackerIdFor('') && mainJobs ? mainJobs : trackerJobs('suggest'); }
  catch (e) { return 'suggestions tracker unreadable: ' + e.message; }                    // rows stay New, retried next tick
  const all = Object.keys(jobs.byKey).map(k => jobs.byKey[k]);
  let done = 0;
  for (let n = 0; n < todo.length && done < 20; n++) {
    const i = todo[n], r = rows[i];
    done++;
    const set = (st, why) => { sh.getRange(i + 1, 12, 1, 2).setValues([[st, why]]); rows[i][11] = st; audit('Job Suggestion', String(r[2]).slice(0, 60), st, '', why); return st; };
    const raw = k => String(r[k] === null || r[k] === undefined ? '' : r[k]);
    const guessed = [2, 3, 4].some(k => raw(k).indexOf('?') !== -1);                     // "2B?" = a guessed unit
    const unitIn = raw(3).replace(/\?/g, '').trim(), tradeIn = raw(4).replace(/\?/g, '').trim();
    const s = { client: raw(1).replace(/[^A-Za-z0-9 &.,'()-]/g, '').trim().slice(0, 80), address: raw(2).replace(/\?/g, '').replace(/\s+/g, ' ').trim().slice(0, 120),
      unit: /^[A-Za-z0-9 #-]{1,10}$/.test(unitIn) ? unitIn : '',
      trade: TRADES.indexOf(tradeIn) !== -1 ? tradeIn : '' };
    const from = cleanFrom(r[7]);
    const sender = raw(9).toLowerCase();
    if (/@([a-z0-9-]+\.)*appfolio\.(com|us)\b/.test(sender) || /appfolio/i.test(raw(1))) { set('Skipped', 'AppFolio email: the Full Turns bot owns it'); continue; }
    const street = streetOnly(s.address);
    if (!/^\d{1,6}[A-Za-z]?\s+[A-Za-z]/.test(street)) {
      handoff('Task Master', 'Job suggestion: no street address', '', 'A job suggestion' + (from ? ' (from ' + from + ')' : '') + ' has no street address (' + (s.client || 'client unknown') + '). Owner task: ask for the street address (house number + street), then queue it again.', [s.client, from, digits(from)]);
      set('Blocked', 'No street address: sent to Task Master'); continue;
    }
    if ((s.address.match(/\b\d{1,6}[A-Za-z]?\s+[A-Za-z]{2,}/g) || []).length > 1) {
      handoff('Task Master', 'Job suggestion with two addresses', '', 'A Job Suggestions Queue row has two addresses in one row (' + (s.client || 'client unknown') + '). It must be one row per address.', [s.client]);
      set('Blocked', 'Two addresses in one row'); continue;
    }
    if (all.some(j => recentOrOpen(j) && sameJob(s, j))) { set('Skipped', 'Already in the tracker'); continue; }
    const earlier = rows.slice(1, i).some(x => String(x[11]) === 'Sent' && sameJob(s, { client: x[1], address: String(x[2]).replace(/\?/g, ''), unit: String(x[3]).replace(/\?/g, ''), trade: String(x[4]).replace(/\?/g, '') })
      && Date.now() - new Date(x[0]).getTime() < 30 * 86400000);
    if (earlier) { set('Skipped', 'Already suggested'); continue; }
    const scope = cleanScope(r[5], [houseNo({ street: street }), STREET_OK.test(street) ? street : '', s.unit].filter(Boolean).concat(safePhrases()));
    const link = /^https:\/\/mail\.google\.com\/[^\s"'<>]{1,300}$/.test(raw(6).trim()) ? raw(6).trim() : '';
    const fromEmail = from !== 'Office chat' && !/^Square #/.test(from);                     // Dec 14: an email row must carry its link
    const noLink = fromEmail && !link;
    const unsure = guessed || !s.trade || (unitIn && !s.unit) || noLink;                   // anything guessed, dropped or unlinked → not sure
    const sure = !unsure && raw(8).trim().toLowerCase() === 'yes' ? 'yes' : 'no';
    const ok = appendTrackerRow('Job Suggestions', [fmt(new Date()), s.client, s.address, s.unit, s.trade, scope.text, link, from, sure]);
    if (!ok) { set('New', 'Tracker has no "Job Suggestions" tab yet: will retry'); return 'no tab'; }
    set('Sent', 'Sent to the tracker (' + (sure === 'yes' ? 'Sure yes: added as Needs Assignment' : 'Sure no: waits in Job Suggestions until a person sets yes') + ')'
      + (sure === 'no' && raw(8).trim().toLowerCase() === 'yes' ? ' (Sure set to no: ' + (noLink ? 'no Gmail link' : 'guessed or unclear field') + ')' : '')
      + (scope.removed ? '; ' + scope.removed + ' unsafe part(s) of the scope removed' : ''));
  }
  return 'ok';
}
/** Dec 14: the Job Suggestions run on its own trigger (no WhatsApp, no trackerTick). Reads only the real tracker. */
function jobSuggestionsTick() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return 'busy';
  try { return suggestTick(null); } finally { lock.releaseLock(); }
}

/** Dec 14 (Adrian): alert when the Full Turns bot stops. The bot writes its last check time in the real tracker's
 *  "Bot Status" tab (B2 = time in milliseconds, B3 = problem text). Every 30 minutes; one email per change, no spam.
 *  Adrian's function, unchanged except that the tracker is read through the read-only door (readTrackerTab) like every
 *  other tracker read, so the "tracker opened in one place only" safety test still holds. It writes nothing there. */
function checkFullTurnsBot() {
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('SUGGEST_TRACKER_ID')) return 'SUGGEST_TRACKER_ID not set';
  const rows = readTrackerTab('Bot Status', true, 'suggest', true);
  if (!rows.length) return 'no Bot Status tab';                       // = Adrian's "if (!sh) return"
  const cell = (r, c) => (rows[r - 1] || [])[c - 1];
  const last = Number(cell(2, 2));
  const problem = String(cell(3, 2) || '').trim();
  const stopped = !last || Date.now() - last > 60 * 60 * 1000;
  const state = stopped ? 'stopped' : problem ? 'problem' : 'ok';
  if (state === (props.getProperty('FT_BOT_STATE') || 'ok')) return state;   // one email per change, no spam
  const text = {
    stopped: 'The Full Turns bot has not checked in for over an hour. AppFolio work orders are NOT being added. Check Railway first (is it paid and running?), then the Google login.',
    problem: 'The Full Turns bot is running but reports a problem: ' + problem,
    ok: 'The Full Turns bot is working again.',
  }[state];
  MailApp.sendEmail(props.getProperty('ALERT_TO'), 'Full Turns bot: ' + state, text);
  props.setProperty('FT_BOT_STATE', state);
  return state;
}

/** Adrian, Dec 14: run once by hand after installing: proves the email arrives. */
function testFullTurnsAlert() {
  MailApp.sendEmail(PropertiesService.getScriptProperties().getProperty('ALERT_TO'), 'TEST: Full Turns bot alert', 'This is only a test. Alerts about the Full Turns bot will arrive here.');
}

/** HQ tabs the agents write for Job Suggestions; created with their header if missing (setup()). */
function ensureHqTab(name, head) {
  const sh = HQ().getSheetByName(name) || HQ().insertSheet(name);
  if (String(sh.getRange(1, 1).getValue()) !== head[0]) sh.getRange(1, 1, 1, head.length).setValues([head]);
  return name;
}

/* ============================== outbox ============================== */
function outbox() {
  const group = prop('GROUP_ID');
  if (postingMode() !== 'ON' || !/@g\.us$/.test(group) || holdReason()) return { rows: [], group: group };
  const sh = HQ().getSheetByName('WhatsApp Outbox');
  const rows = sh.getDataRange().getValues();
  const out = [];
  const cutoff = Date.now() - STALE_SEND_MINUTES * 60 * 1000;
  let dropped = 0;
  for (let i = 1; i < rows.length && out.length < MAX_POSTS_PER_RUN; i++) {
    const r = rows[i];
    if (r[7] !== 'Auto (safety-checked)' || r[8] !== 'Waiting') continue;
    const made = r[1] instanceof Date ? r[1].getTime() <= cutoff : String(r[1]) <= fmt(new Date(cutoff));
    if (made) {                                                     // never send late (bot was down): drop, don't save it up
      sh.getRange(i + 1, 9, 1, 4).setValues([['Dropped', '', '', 'Not sent within ' + STALE_SEND_MINUTES + ' minutes; dropped, never resent']]);
      audit('WhatsApp', '', 'Dropped (too late to send)', '', 'Outbox row ' + (i + 1));
      dropped++;
      continue;
    }
    const to = String(r[2]).replace(/^'/, '');
    let extra = {}; try { extra = JSON.parse(r[12] || '{}'); } catch (e) { extra = {}; }
    const reasons = to === group ? unsafeReasons(r[4], extra.allowed) : ['not the Floor 1 group'];
    if (reasons.length) {
      sh.getRange(i + 1, 9, 1, 4).setValues([['Blocked', '', '', reasons.join(', ')]]);
      redFlag('WhatsApp post blocked', '', 'Blocked at send time: ' + reasons.join(', '), 'High');
      continue;
    }
    sh.getRange(i + 1, 9).setValue('Sending');
    out.push({ row: i + 1, to: group, text: String(r[4]), mentions: extra.mentions || [], allowed: extra.allowed || [] });
  }
  if (dropped) redFlag('WhatsApp send dropped (too late)', '', dropped + ' Outbox row(s) were not sent within ' + STALE_SEND_MINUTES + ' minutes (bot down?). Dropped, never sent later. See Audit Log.', 'Medium');
  return { rows: out, group: group };
}
function markSent(d) {
  const sh = HQ().getSheetByName('WhatsApp Outbox');
  sh.getRange(d.row, 9, 1, 4).setValues([[d.ok ? 'Sent' : 'Failed', d.ok ? fmt(new Date()) : '', d.id || '', d.error || '']]);
  if (d.ok) audit('WhatsApp', '', 'Sent to the Floor 1 group', sh.getRange(d.row, 5).getValue(), 'Outbox row ' + d.row);
  else redFlag('WhatsApp send failed', '', 'Outbox row ' + d.row + ': ' + (d.error || 'unknown error') + '. Dropped, it will not be resent.', 'Medium');
  return { ok: true };
}

/* ============================== status, media, setup ============================== */
function setStatus(d) {
  const sh = HQ().getSheetByName('Config');
  const rows = sh.getDataRange().getValues();
  if (d.status === 'started') P().setProperty('RESNAPSHOT', 'WhatsApp bot restarted');   // restart = silent snapshot, no catch-up
  const val = d.status + ' @ ' + fmt(new Date());
  for (let i = 0; i < rows.length; i++) if (rows[i][0] === 'whatsapp_bot_status') { sh.getRange(i + 1, 2).setValue(val); return; }
  sh.appendRow(['whatsapp_bot_status', val]);
}
function saveMedia(m) {
  const ext = m.fileName && m.fileName.indexOf('.') !== -1 ? '' : '.' + ((m.mime || 'application/octet-stream').split('/')[1] || 'bin').split(';')[0];
  const name = Utilities.formatDate(new Date(), TZ, 'yyyyMMdd-HHmmss') + '_' + idDigits(m.fromJid || m.from) + '_' + (m.fileName || m.type + ext);
  const blob = Utilities.newBlob(Utilities.base64Decode(m.media), m.mime || 'application/octet-stream', name);
  const fid = prop('UPLOAD_FOLDER_ID');
  return fid ? DriveApp.getFolderById(fid).createFile(blob) : DriveApp.createFile(blob);
}

/* ============================== Board fill: Floor 1 HQ "Work Orders" (never the tracker) ==============================
 * Fills EMPTY boxes on the Floor 1 Boards from what the WhatsApp Manager sees. Never overwrites what a person typed.
 *  - Assigned Workers (J)  ← the tracker's Assigned Worker (H), once the row looks the same on two reads.
 *  - Date Started (H)      ← a worker says started / on site, or the tracker shows In Progress. Status Needs Scheduling /
 *                            Scheduled → Active, only in the same step that fills Date Started.
 *  - Suggestion (W)        ← "DONE|yyyy-MM-dd|why" when a worker says done or the tracker shows Completed / Invoiced / Paid.
 *                            The board shows "Done? Confirm"; David's click sets Completed. "Not yet" writes "NO|date".
 *  - Photos / videos       ← sent in the Floor 1 group (GROUP_ID) by anyone in the group: moved into the job's Drive Folder (P),
 *                            Docs Status Missing → Partial. The job comes from the caption (WO # or house number + street),
 *                            or (no caption) the last job that sender named in the past 30 minutes, if it is still open and,
 *                            for a worker, they are in its Assigned Workers. Only open jobs (not Completed, Invoiced, Past
 *                            Finished or Cancelled) are matched. Photos that arrive before the
 *                            caption (albums) wait 10 minutes for it.
 * A job is matched only when exactly ONE open HQ row fits; otherwise nothing is written.
 * Switch: HQ Config BOARD_FILL = OFF | DRY_RUN | ON (missing = DRY_RUN, anything else = OFF). DRY_RUN writes only Audit Log rows
 * ("Would set ...", "Would move N photos") and leaves photos in WhatsApp Uploads. Never writes the tracker. Copies no message text:
 * only worker names (from the tracker), dates, fixed words and Drive files.
 */
function boardMode() {
  const v = String(configValue('BOARD_FILL') || '').trim().toUpperCase();
  return v === '' ? 'DRY_RUN' : (v === 'ON' || v === 'DRY_RUN' ? v : 'OFF');
}
const HQC = { wo: 0, client: 1, address: 2, unit: 3, started: 7, finished: 8, workers: 9, status: 10, docs: 11, folder: 15, updated: 20, by: 21, suggest: 22 };
const HQ_CLOSED = ['Past Finished', 'Cancelled'];
const HQ_DONE = ['Completed', 'Invoiced', 'Past Finished', 'Cancelled'];
const PHOTO_MEMORY_MINUTES = 30;
const PHOTO_WAIT_MINUTES = 10;
const blank = v => String(v === undefined || v === null ? '' : v).trim() === '';
const ymd = v => v instanceof Date ? Utilities.formatDate(v, TZ, 'yyyy-MM-dd') : (/^\d{4}-\d\d-\d\d/.test(String(v || '')) ? String(v).slice(0, 10) : Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'));
const todayYmd = () => Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');

function hqSheet() { return HQ().getSheetByName('Work Orders'); }
/** Open HQ jobs: [{ row, r }] (r = the row's values, A to W). */
function hqRows() {
  const sh = hqSheet();
  if (!sh) return [];
  if (boardMode() === 'ON' && String(sh.getRange(1, HQC.suggest + 1).getValue()).trim() !== 'Suggestion') sh.getRange(1, HQC.suggest + 1).setValue('Suggestion');
  return sh.getDataRange().getValues().slice(1).map((r, i) => ({ row: i + 2, r: r }))
    .filter(x => !blank(x.r[HQC.wo]) && HQ_CLOSED.indexOf(String(x.r[HQC.status]).trim()) === -1);
}
const hqWoKey = s => String(s || '').toLowerCase().replace(/^\s*wo\s*[-#]?\s*/, '').trim();
const hqHouseNo = a => (String(a || '').match(/^\s*(\d{1,6})\b/) || [])[1] || '';
function streetWordsOf(addr) {
  return streetOnly(addr).replace(/^\d+\s*/, '').split(/[\s.]+/).filter(w => /^[A-Za-z]{3,}$/.test(w) && !STREET_SUFFIX.test(w));
}
/** The HQ row for a tracker job: same WO # (4985-1 = WO-4985-1), else same house number + a street word (+ unit when both have one). */
function hqForTracker(j, rows) {
  if (j.wo && j.wo !== '-') {
    const hits = rows.filter(x => hqWoKey(x.r[HQC.wo]) === hqWoKey(j.wo));
    if (hits.length === 1) return hits[0];
    if (hits.length > 1) return null;
  }
  const no = houseNo(j), words = streetWordsOf(j.address).map(w => w.toLowerCase());
  if (!no || !words.length) return null;
  const hits = rows.filter(x => hqHouseNo(x.r[HQC.address]) === no
    && streetWordsOf(x.r[HQC.address]).some(w => words.indexOf(w.toLowerCase()) !== -1)
    && (!j.unit || blank(x.r[HQC.unit]) || normUnit(j.unit) === normUnit(x.r[HQC.unit])));
  return hits.length === 1 ? hits[0] : null;
}
/** The HQ row a message names: its WO # (F1-261209-03, WO-4985-1, 4985-1), else house number + street word (+ unit). */
function hqForText(raw, rows) {
  const t = String(raw || '').replace(/\bwo\s*[-#]?\s*(?=\d)/gi, ' ');      // "WO-4985-1", "WO #4985-1" → " 4985-1"
  const byWo = rows.filter(x => {
    const k = hqWoKey(x.r[HQC.wo]);
    return k.length >= 3 && new RegExp('(^|[^a-z0-9-])' + k.replace(/[^a-z0-9]/g, c => '\\' + c) + '($|[^a-z0-9-])', 'i').test(t);
  });
  if (byWo.length === 1) return byWo[0];
  if (byWo.length > 1) return null;
  const nums = t.match(/\d+/g) || [];
  const hits = rows.filter(x => {
    const no = hqHouseNo(x.r[HQC.address]);
    return no && nums.indexOf(no) !== -1 && streetWordsOf(x.r[HQC.address]).some(w => new RegExp('\\b' + w + '\\b', 'i').test(t));
  });
  if (hits.length <= 1) return hits[0] || null;
  const unitM = t.match(/(?:\bunit|\bapt\.?|#)\s*([A-Za-z0-9-]{1,6})/i);
  if (unitM) { const u = hits.filter(x => normUnit(x.r[HQC.unit]) === unitM[1].toLowerCase()); if (u.length === 1) return u[0]; }
  return null;
}
/** Write only the given boxes of one HQ row (checks it is still the same WO), stamp it, one Audit Log row per box. */
function hqSet(x, changes, note) {
  const keys = Object.keys(changes);
  if (!keys.length) return [];
  const mode = boardMode();
  if (mode === 'OFF') return [];
  const NAMES0 = { started: 'Date Started', workers: 'Assigned Workers', status: 'Status', docs: 'Docs Status', suggest: 'Suggestion' };
  if (mode === 'DRY_RUN') { keys.forEach(c => audit('Work Order', x.r[HQC.wo], 'Would set ' + (NAMES0[c] || c), String(changes[c]).replace(/^'/, ''), 'BOARD_FILL dry run. ' + note)); return []; }
  const sh = hqSheet();
  if (String(sh.getRange(x.row, 1).getValue()).trim() !== String(x.r[HQC.wo]).trim()) return [];   // row moved: skip this time
  const NAMES = { started: 'Date Started', workers: 'Assigned Workers', status: 'Status', docs: 'Docs Status', suggest: 'Suggestion' };
  keys.forEach(c => {
    sh.getRange(x.row, HQC[c] + 1).setValue(changes[c]);
    x.r[HQC[c]] = changes[c];
    audit('Work Order', x.r[HQC.wo], NAMES[c] || c, changes[c], note);
  });
  sh.getRange(x.row, HQC.updated + 1).setValue(fmt(new Date()));
  sh.getRange(x.row, HQC.by + 1).setValue(ACTOR);
  return keys;
}
function startChanges(x) {
  if (!blank(x.r[HQC.started]) || !blank(x.r[HQC.finished])) return {};
  const ch = { started: "'" + todayYmd() };                          // leading ' keeps it text (Sheets would make it a Date)
  if (['', 'Needs Scheduling', 'Scheduled'].indexOf(String(x.r[HQC.status]).trim()) !== -1) ch.status = 'Active';
  return ch;
}
/** "DONE|date|why", or '' when the job is already done, a Done? is already waiting, or David said "Not yet" today. */
function doneSuggestion(x, date, why) {
  if (HQ_DONE.indexOf(String(x.r[HQC.status]).trim()) !== -1) return '';
  const cur = String(x.r[HQC.suggest] || '').trim();
  if (/^DONE\|/.test(cur)) return '';
  if (/^NO\|/.test(cur) && cur.slice(3, 13) >= todayYmd()) return '';
  return 'DONE|' + date + '|' + String(why).replace(/\|/g, '/').slice(0, 80);
}
/** Called by trackerTick with the jobs that looked the same on two reads. Only empty boxes are filled. */
function boardFill(list) {
  if (!list || !list.length) return;
  let rows;
  try { rows = hqRows(); } catch (e) { return; }
  if (!rows.length) return;
  list.forEach(j => {
    try {
      if (j.state === 'cancelled' || j.state === 'waiting') return;
      const x = hqForTracker(j, rows);
      if (!x) return;
      const ch = {};
      if (j.worker && blank(x.r[HQC.workers])) ch.workers = j.worker;
      if (/^in progress$/i.test(j.status)) Object.assign(ch, startChanges(x));
      if (j.state === 'done') { const s = doneSuggestion(x, j.completed ? ymd(j.completed) : todayYmd(), 'Tracker shows ' + j.status); if (s) ch.suggest = s; }
      hqSet(x, ch, 'From the tracker (' + label(j) + ')');
    } catch (e) { /* one bad row never stops the others */ }
  });
}
/** A worker's "started" / "done" report about one known job (GC Reports row, Sure yes). */
function boardFromWorker(j, kind, worker) {
  try {
    const x = hqForTracker(j, hqRows());
    if (!x) return;
    const ch = {};
    if (blank(x.r[HQC.workers]) && j.worker) ch.workers = j.worker;
    if (kind === 'started') Object.assign(ch, startChanges(x));
    if (kind === 'done') { const s = doneSuggestion(x, todayYmd(), worker + ' said done in WhatsApp'); if (s) ch.suggest = s; }
    hqSet(x, ch, worker + ' said ' + kind + ' in WhatsApp');
  } catch (e) { /* the GC Reports row is already written; the board can wait */ }
}

/* ---------- photos ---------- */
/** Who may file photos / videos: ANYONE in the Floor 1 group (Dec 13, David: "photos and videos for anyone").
 *  Admins and workers keep their names; anyone else is "G" + their number. Never a private chat or another group. '' = nobody. */
function photoSender(m, inGroup) {
  if (!inGroup) return '';                                          // the Floor 1 group (GROUP_ID) only: never a private chat or another group
  const admin = adminName(m.fromJid) || adminName(m.fromAlt) || adminName(m.from);
  if (admin) return 'A' + admin;
  let w = '';
  try { w = workerFor(m, trackerWorkers()); } catch (e) { /* tracker unreadable: still a group member */ }
  if (w) return 'W' + w;
  const id = String(m.from || m.fromJid || '').split('@')[0].split(':')[0].replace(/\D/g, '');
  return id ? 'G' + id : '';
}
/** How a sender shows in the Audit Log and the board's Updated By. */
const whoLabel = who => who[0] === 'G' ? 'group member ' + who.slice(1) : who.slice(1);
const memKey = who => 'PHOTOJOB_' + who.replace(/\W/g, '_');
const waitKey = who => 'PHOTOWAIT_' + who.replace(/\W/g, '_');
function remember(who, wo) { P().setProperty(memKey(who), JSON.stringify({ wo: String(wo).trim(), t: Date.now() })); }
function recall(who) {
  try {
    const v = JSON.parse(P().getProperty(memKey(who)) || 'null');
    return v && Date.now() - v.t < PHOTO_MEMORY_MINUTES * 60000 ? v.wo : '';
  } catch (e) { return ''; }
}
function folderIdOf(url) { return (String(url || '').match(/\/folders\/([A-Za-z0-9_-]{10,})/) || [])[1] || ''; }
/** Moves the files into the job's Drive Folder; Docs Status Missing → Partial. Returns the note for WhatsApp Inbox. */
function fileToJob(x, files, who, how) {
  const fid = folderIdOf(x.r[HQC.folder]);
  if (!fid) return ' | not filed: ' + x.r[HQC.wo] + ' has no Drive Folder';
  const mode = boardMode();
  remember(who, x.r[HQC.wo]);
  if (mode !== 'ON') {
    if (mode === 'DRY_RUN') audit('Work Order', x.r[HQC.wo], 'Would move photos', String(files.length), 'BOARD_FILL dry run. From ' + whoLabel(who) + ' in the Floor 1 group; left in WhatsApp Uploads');
    return ' | not filed (BOARD_FILL ' + mode + '), would go to ' + x.r[HQC.wo] + (how ? ' ' + how : '');
  }
  const folder = DriveApp.getFolderById(fid);
  files.forEach(f => f.moveTo(folder));
  const ch = {};
  if (blank(x.r[HQC.docs]) || String(x.r[HQC.docs]).trim() === 'Missing') ch.docs = 'Partial';
  hqSet(x, ch, 'Photos from ' + whoLabel(who) + ' in WhatsApp');
  audit('Work Order', x.r[HQC.wo], 'Photos added', String(files.length), 'From ' + whoLabel(who) + ' in WhatsApp, moved into the job\'s Drive folder' + (how ? ' (' + how + ')' : ''));
  remember(who, x.r[HQC.wo]);
  return ' | filed in ' + x.r[HQC.wo] + (how ? ' ' + how : '');
}
/** Photos waiting for a caption (an album's caption can arrive after its first photos). */
function takeWaiting(who) {
  const list = JSON.parse(P().getProperty(waitKey(who)) || '[]').filter(w => Date.now() - w.t < PHOTO_WAIT_MINUTES * 60000);
  P().setProperty(waitKey(who), '[]');
  return list.map(w => { try { return DriveApp.getFileById(w.id); } catch (e) { return null; } }).filter(Boolean);
}
/** HQ rows photos and job-naming messages may use: open jobs only (a repeat address must not reach an old job's folder). */
function hqOpenRows() { return hqRows().filter(x => HQ_DONE.indexOf(String(x.r[HQC.status]).trim()) === -1); }
/** The remembered job, for a photo with no caption: still open, and a worker must be assigned to it (HQ column J). */
function recalledJob(who, rows) {
  const wo = recall(who);
  if (!wo) return null;
  const x = rows.filter(y => String(y.r[HQC.wo]).trim() === wo)[0] || null;
  if (!x) return null;
  if (who[0] === 'W' && namesOf(x.r[HQC.workers]).indexOf(who.slice(1)) === -1) return null;
  return x;
}
function photoFiling(m, file, inGroup) {
  const isPhotoOrVideo = ['image', 'video'].indexOf(m.type) !== -1 || (m.type === 'document' && /^(image|video)\//i.test(String(m.mime || '')));
  if (!isPhotoOrVideo) return '';
  const who = photoSender(m, inGroup);
  if (!who) return ' | not filed (not sent in the Floor 1 group)';
  let rows;
  try { rows = hqOpenRows(); } catch (e) { return ' | not filed (HQ unreadable)'; }
  let x = m.text ? hqForText(m.text, rows) : null;
  if (x) return fileToJob(x, takeWaiting(who).concat([file]), who);
  x = recalledJob(who, rows);
  if (x) return fileToJob(x, [file], who, 'by last named job, no job in the caption');   // easy to spot a misfile
  const list = JSON.parse(P().getProperty(waitKey(who)) || '[]').filter(w => Date.now() - w.t < PHOTO_WAIT_MINUTES * 60000);
  list.push({ id: file.getId(), t: Date.now() });
  P().setProperty(waitKey(who), JSON.stringify(list.slice(-30)));
  return ' | not filed yet: no open job named (put the WO # or street in the caption)';
}
/** A text naming one job ("2501 Woodland", "F1-261209-03") from anyone in the Floor 1 group: the next photos go there. */
function rememberNamedJob(m, inGroup) {
  const x = hqForText(m.text, hqOpenRows());
  if (!x) return;
  const who = photoSender(m, inGroup);
  if (!who) return;
  remember(who, x.r[HQC.wo]);
  const waiting = takeWaiting(who);
  if (waiting.length) fileToJob(x, waiting, who);
}

/** Run once from the editor. Dec 14: removes the WhatsApp trigger (trackerTick) and installs only jobSuggestionsTick
 *  (every 5 minutes) and checkFullTurnsBot (every 30 minutes). Logs both trackers and every tracker id ever opened
 *  (test 17: the test copy and, once SUGGEST_TRACKER_ID is set, the real tracker; nothing else). */
const TRIGGERS = { jobSuggestionsTick: 5, checkFullTurnsBot: 30 };
function setup() {
  HQ().getName(); DriveApp.getRootFolder();
  const p = P();
  p.setProperty('RESNAPSHOT', 'setup() run');                      // if trackerTick is ever turned back on: a silent snapshot first
  const triggers = ScriptApp.getProjectTriggers();
  triggers.filter(t => t.getHandlerFunction() === 'trackerTick').forEach(t => ScriptApp.deleteTrigger(t));
  Object.keys(TRIGGERS).forEach(fn => {
    if (!triggers.some(t => t.getHandlerFunction() === fn)) ScriptApp.newTrigger(fn).timeBased().everyMinutes(TRIGGERS[fn]).create();
  });
  Logger.log('Triggers: trackerTick (WhatsApp) removed; jobSuggestionsTick every 5 min; checkFullTurnsBot every 30 min');
  Logger.log('ALERT_TO: ' + (prop('ALERT_TO') || '(NOT SET: checkFullTurnsBot cannot email)') + ' | Full Turns bot state: ' + (prop('FT_BOT_STATE') || 'ok'));
  Logger.log('TRACKER_ID (everything: tracker reads, posts, GC Reports, board fill): ' + (prop('TRACKER_ID') || '(not set)') + (prop('TRACKER_ID') ? ' = "' + readTrackerTab(null) + '"' : ''));
  Logger.log('SUGGEST_TRACKER_ID (Job Suggestions only: append A-I; read Work Orders + Finished): ' + (prop('SUGGEST_TRACKER_ID') ? prop('SUGGEST_TRACKER_ID') + ' = "' + readTrackerTab(null, false, 'suggest') + '"' : '(not set: suggestions go to TRACKER_ID)'));
  Logger.log('HQ tabs ready: ' + ensureHqTab('Job Suggestions Queue', QUEUE_HEAD) + ', ' + ensureHqTab('Email Log', EMAIL_LOG_HEAD));
  Logger.log('WhatsApp posting: ' + postingMode() + ' (Dec 14 plan: must be OFF)');
  Logger.log('Trackers ever opened by this script: ' + (prop('TRACKERS_OPENED') || 'none'));
  Logger.log('First Job Suggestions run: ' + jobSuggestionsTick() + ' | Full Turns bot: ' + (prop('ALERT_TO') ? checkFullTurnsBot() : 'not checked (set ALERT_TO first)'));
}
