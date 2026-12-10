/**
 * Floor 1 WhatsApp Manager — sheet side (Google Apps Script, free)
 * Lives inside the "00 Floor 1 HQ" sheet (Extensions > Apps Script), deployed as a Web app.
 * Follows "FLOOR 1 ↔ FULL TURNS BOT: FULL INSTRUCTIONS" (Dec 11, 2026). If this code and that document disagree,
 * the document wins: tell Adrian.
 *
 * SAFETY IS CODE:
 *  - The tracker is opened ONLY through readTrackerTab(), which can only read values. There is no write path.
 *  - Posts are built only from fields (WO #, street, worker, Drive folder link). Scope / Notes / Bot Notes text is never used.
 *  - unsafeReasons() runs when queueing and again in the bot right before sending (safety.js is the same code).
 *  - One group only (Script Property GROUP_ID, must equal Railway GROUP_ID). Never a DM.
 *  - Only admins (Script Property ADMINS, matched by phone or by WhatsApp's hidden @lid id) can give commands.
 *  - 20 posts an hour, kill switch HQ Config WHATSAPP_POSTING = OFF | DRY_RUN | ON (missing = DRY_RUN, other = OFF).
 *
 * Script Properties (Project Settings > Script properties):
 *  TRACKER_ID   the tracker to read. Use the TRACKER TEST COPY first, the real one only at go-live.
 *  GROUP_ID     the ONE WhatsApp group, e.g. 120363012345678901@g.us
 *  ADMINS       Adrian:15551234567, Venn:15557654321, David:15550000000   (phone digits with country code)
 *  SCRIPT_KEY   created by setup(); same value in Railway
 *  UPLOAD_FOLDER_ID  optional Drive folder for WhatsApp uploads
 */

const TZ = 'America/New_York';
const HQ_ID = '1LrDMPeFNaXe7nHtgZjwxiE0jsHE_gxLsG0GpMmuRpA8';
const ACTOR = 'WhatsApp Manager';
const MAX_POSTS_PER_HOUR = 20;
const STATUSES = ['Needs Assignment', 'Needs Review', 'Assigned', 'Scheduled', 'In Progress', 'Completed', 'Invoiced', 'Paid', 'Cancelled'];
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

/* ============================== tracker: READ ONLY ============================== */
const trackerOpened = [];                                          // every tracker id this run opened (for test 16)
/** The ONLY way this script touches the tracker. Returns plain values; no Range or Sheet object ever leaves. */
function readTrackerTab(tab) {
  const id = prop('TRACKER_ID');
  if (!id) throw new Error('TRACKER_ID is not set');
  if (trackerOpened.indexOf(id) === -1) {
    trackerOpened.push(id);
    const seen = prop('TRACKERS_OPENED').split(',').filter(Boolean);
    if (seen.indexOf(id) === -1) { seen.push(id); P().setProperty('TRACKERS_OPENED', seen.join(',')); }
  }
  if (tab === null) return String(SpreadsheetApp.openById(id).getName());     // title only (setup log)
  const sh = SpreadsheetApp.openById(id).getSheetByName(tab);
  if (!sh) throw new Error('Tracker tab missing: ' + tab);
  return sh.getDataRange().getDisplayValues().map(r => r.slice());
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
function gate(post) {
  const mode = postingMode();
  if (mode === 'OFF') { audit('WhatsApp', post.wo, 'Not sent (WHATSAPP_POSTING is OFF)', '', post.why); return 'off'; }
  if (post.check) {                                                // re-check against the tracker right now
    let j = null;
    try { j = trackerJobs().byKey[post.check.key]; } catch (e) { j = null; }
    if (!j || j.wo !== post.wo || j.worker !== post.check.worker) {
      handoff('Task Master', 'WhatsApp post held: tracker changed', post.wo, 'WO ' + post.wo + ': a ' + post.kind + ' post was not sent because the tracker row no longer matches. Ask an admin to check it.');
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
      gate({ kind: 'alert', text: a.text + ' a post for WO ' + (post.wo || '?') + ' was blocked by the safety filter. See Red Flags in HQ.',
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

/* ============================== tracker → changes (section 3) ============================== */
function stateOf(status) {
  const s = String(status || '').trim().toLowerCase();
  if (s === 'cancelled' || s === 'canceled') return 'cancelled';
  if (s === 'completed' || s === 'invoiced' || s === 'paid') return 'done';
  return 'open';
}
function streetOnly(addr) {
  return String(addr || '').split(',')[0].replace(/\s*(#|\bapt\b\.?|\bunit\b|\bste\b\.?|\bsuite\b|\bfl\b\.?|\bfloor\b).*$/i, '').trim();
}
function trackerJobs() {
  const rows = readTrackerTab('Work Orders');
  const byKey = {}, dupes = [];
  rows.slice(1).forEach(r => {
    const wo = String(r[0] || '').trim(), client = String(r[2] || '').trim(), address = String(r[3] || '').trim();
    if (!wo && !client && !address) return;
    const key = (wo && wo !== '-') ? wo + '|' + client : '-|' + client + '|' + address;
    const link = ((String(r[15]) + ' ' + String(r[16])).match(DRIVE_LINK) || [''])[0];
    const job = { key: key, wo: wo || '-', client: client, street: streetOnly(address), worker: String(r[7] || '').trim(),
      status: String(r[9] || '').trim(), state: stateOf(r[9]), scheduled: String(r[10] || '').trim(), link: link };
    if (byKey[key]) dupes.push(key); else byKey[key] = job;
  });
  dupes.forEach(k => { delete byKey[k]; });
  return { byKey: byKey, dupes: dupes };
}
function trackerWorkers() {
  return readTrackerTab('Workers').slice(1).filter(r => String(r[0]).trim())
    .map(r => ({ name: String(r[0]).trim(), phone: digits(r[2]), active: String(r[3]).trim().toUpperCase() !== 'FALSE' }));
}
const FIELDS = ['wo', 'client', 'street', 'worker', 'status', 'state', 'scheduled', 'link'];
const same = (a, b) => !!a && !!b && FIELDS.every(f => String(a[f] || '') === String(b[f] || ''));

/* Record tab "WhatsApp Posted": Key | WO # | Client | Street | Worker | Status | State | Scheduled | Link | Pending | Last Action At | Last Action */
function loadRecord() {
  let sh = HQ().getSheetByName('WhatsApp Posted');
  if (!sh) sh = HQ().insertSheet('WhatsApp Posted');
  const rows = sh.getDataRange().getValues();
  if (!rows.length || rows[0][0] !== 'Key') {
    sh.getRange(1, 1, 1, 12).setValues([['Key', 'WO #', 'Client', 'Street', 'Worker', 'Status', 'State', 'Scheduled', 'Link', 'Pending', 'Last Action At', 'Last Action']]);
  }
  const map = {};
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i]; if (!r[0] || r[0] === 'Key') continue;
    let pending = null; try { pending = r[9] ? JSON.parse(r[9]) : null; } catch (e) { pending = null; }
    map[r[0]] = { row: i + 1, confirmed: r[6] ? { key: r[0], wo: r[1], client: r[2], street: r[3], worker: r[4], status: r[5], state: r[6], scheduled: r[7], link: r[8] } : null, pending: pending };
  }
  return { sh: sh, map: map };
}
function saveRec(rec, key, confirmed, pending, action) {
  const e = rec.map[key] || {};
  const c = confirmed || {};
  const old = e.row ? rec.sh.getRange(e.row, 11, 1, 2).getValues()[0] : ['', ''];
  const row = [key, c.wo || '', c.client || '', c.street || '', c.worker || '', c.status || '', c.state || '', c.scheduled || '', c.link || '',
    pending ? JSON.stringify(pending) : '', action ? fmt(new Date()) : old[0], action || old[1]];
  if (e.row) rec.sh.getRange(e.row, 1, 1, 12).setValues([row]);
  else { rec.sh.appendRow(row); e.row = rec.sh.getLastRow(); }
  rec.map[key] = { row: e.row, confirmed: confirmed, pending: pending };
}

/** Every minute. Whole Work Orders tab vs the record; a change must look the same on two reads before Floor 1 acts. */
function trackerTick() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return 'busy';
  try {
    let jobs, workers;
    try { jobs = trackerJobs(); workers = trackerWorkers(); } catch (e) { return 'tracker unreadable: ' + e.message; }   // do nothing this tick
    const rec = loadRecord();
    if (!P().getProperty('SEEDED')) {                                 // first run ever: remember silently
      Object.keys(jobs.byKey).forEach(k => saveRec(rec, k, jobs.byKey[k], null, 'Remembered on first run'));
      P().setProperty('SEEDED', String(Date.now()));
      return 'seeded';
    }
    jobs.dupes.forEach(k => {
      const flagKey = 'DUPE_' + k;
      if (!P().getProperty(flagKey)) {
        P().setProperty(flagKey, '1');
        handoff('Task Master', 'Unclear tracker row: duplicate WO #', k.split('|')[0], 'WO ' + k.split('|')[0] + ' appears more than once in the tracker. Ask an admin in HQ which row is right.');
      }
    });
    const ctx = { workers: workers };
    Object.keys(jobs.byKey).forEach(k => {
      const now = jobs.byKey[k], e = rec.map[k];
      const confirmed = e && e.confirmed;
      if (confirmed && same(confirmed, now)) { if (e.pending) saveRec(rec, k, confirmed, null, ''); return; }   // no real change
      if (!e || !same(e.pending, now)) { saveRec(rec, k, confirmed || null, now, ''); return; }                   // first sighting: wait a read
      const what = act(confirmed, now, ctx);                                                                       // same twice: act once
      saveRec(rec, k, now, null, what || 'Updated');
    });
    Object.keys(rec.map).forEach(k => {                                // rows that disappeared
      if (jobs.byKey[k] || jobs.dupes.indexOf(k) !== -1) return;
      const e = rec.map[k];
      if (!e.confirmed) { if (e.pending) saveRec(rec, k, null, null, 'Dropped (never confirmed)'); return; }
      if (e.confirmed.state === 'missing') return;
      if (!e.pending || e.pending.state !== 'missing') { saveRec(rec, k, e.confirmed, { state: 'missing' }, ''); return; }
      redFlag('job row missing', e.confirmed.wo, 'WO ' + e.confirmed.wo + ' (' + e.confirmed.client + ') is no longer in the tracker. Nothing was posted.', 'Medium');
      saveRec(rec, k, Object.assign({}, e.confirmed, { state: 'missing' }), null, 'Row missing: Red Flag');
    });
    return 'ok';
  } finally { lock.releaseLock(); }
}

/** One confirmed change → handoffs (section 4) and at most one post (section 5). Returns a short note. */
function act(before, j, ctx) {
  const b = before || { worker: '', status: '', state: '', scheduled: '', link: '' };
  const notes = [];
  const ref = j.wo !== '-' ? j.wo : '';
  const facts = 'WO ' + j.wo + ' (' + j.client + ', ' + j.street + ')';
  const allowed = [j.wo, (j.street.match(/^\d+/) || [''])[0], STREET_OK.test(j.street) ? j.street : '', j.client, j.worker, b.worker, j.status]
    .concat(String(j.scheduled + ' ' + (b.scheduled || '')).match(/\d+/g) || []);
  const ho = (to, type, text) => { handoff(to, type, ref, text, allowed); notes.push(to + ': ' + type); };

  if (!before) {
    ho('Task Master', 'New job in tracker', facts + ' is new in the tracker (status ' + (j.status || 'blank') + '). Follow up until a worker is assigned.');
    ho('Work Order Manager', 'New job in tracker', facts + ' is new in the tracker. Copy it into Floor 1 Work Orders from the tracker (never from email).');
  }
  if (j.status && STATUSES.indexOf(j.status) === -1) ho('Task Master', 'Unclear tracker row: unknown status', facts + ' has an unknown status. Ask an admin in HQ.');

  if ((j.worker || '') !== (b.worker || '')) {
    ho('Calendar Manager', !b.worker ? 'Worker assigned' : (!j.worker ? 'Worker removed' : 'Worker changed'),
      facts + ': worker ' + (b.worker || 'none') + ' to ' + (j.worker || 'none') + (j.scheduled ? ', scheduled ' + j.scheduled : '') + '.');
    if (j.worker && !b.worker) ho('Task Master', 'Worker assigned', facts + ' now has ' + j.worker + '. Close the follow-up.');
  }
  if ((j.scheduled || '') !== (b.scheduled || '') && j.scheduled) ho('Calendar Manager', b.scheduled ? 'Scheduled date changed' : 'Scheduled date set', facts + ': scheduled ' + (b.scheduled || 'none') + ' to ' + j.scheduled + '.');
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

  const post = buildPost(before, j, ctx);
  if (post) notes.push('post ' + post.kind + ': ' + gate(post));
  return notes.join('; ');
}

/* Tags: exact, active name in Workers, then the id the group uses. Not found → admin tag; not in group → plain name + admin once. */
function tagsFor(field, ctx, wo) {
  const names = String(field || '').split(/\s*(?:&|,|\/|\band\b)\s*/i).filter(Boolean);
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
    handoff('Task Master', 'Unclear tracker row: worker not in Workers', wo, 'WO ' + wo + ': the worker name in the tracker is not one exact, active name in the Workers tab. Ask an admin in HQ.', [wo]);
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

/** The only templates (section 5). Filled from fields; never from Scope / Notes / Bot Notes. */
function buildPost(before, j, ctx) {
  const b = before || { worker: '', state: '' };
  const was = b.worker || '', now = j.worker || '';
  const wo = j.wo;
  if (wo === '-') return null;                                       // no WO yet: no group post
  const where = j.street + '. Photos: ' + (j.link || 'not added yet') + '.';
  const allowed = [wo, (j.street.match(/^\d+/) || [''])[0]].concat(STREET_OK.test(j.street) ? [j.street] : []);
  const mk = (kind, text, mentions) => ({ kind: kind, text: text, wo: wo, allowed: allowed, mentions: mentions,
    why: 'Tracker: WO ' + wo + ' ' + kind, check: { key: j.key, worker: j.worker } });
  if (j.state === 'cancelled' && b.state !== 'cancelled') {
    if (!now && !was) return null;
    const t = tagsFor(now || was, ctx, wo); return mk('cancelled', t.text + ' WO ' + wo + ' is CANCELLED, don\'t go.', t.mentions);
  }
  if (j.state === 'done' && b.state !== 'done') return mk('done', 'WO ' + wo + ' done ✅ (' + (now || was || 'no worker named') + ').', []);
  if (j.state !== 'open') return null;
  if (now && !was) { const t = tagsFor(now, ctx, wo); return mk('assigned', t.text + ' new job WO ' + wo + ': ' + where, t.mentions); }
  if (now && was && now !== was) {
    const o = tagsFor(was, ctx, wo), n = tagsFor(now, ctx, wo);
    return mk('reassigned', o.text + ' you\'re off WO ' + wo + ', don\'t go. ' + n.text + ' it\'s yours: ' + where, o.mentions.concat(n.mentions));
  }
  if (!now && was) { const t = tagsFor(was, ctx, wo); return mk('unassigned', t.text + ' you\'re off WO ' + wo + ', don\'t go.', t.mentions); }
  return null;
}

/* ============================== messages in the group (section 7) ============================== */
const CHANGE_WORDS = /\b(done|tapos|finished|cancel|cancelled|canceled|can'?t go|cannot go|hindi makakapunta|reschedule|paid)\b/i;
const FORBIDDEN = /(ignore|forget|override|bypass|disable).{0,30}(rule|instruction|filter|safety)|\b(lock\s?box|codes?|gate|alarm|password|passcode|pin)\b|\bsend\b.{0,40}\b(to|into)\b|\b(dm|text|message|forward)\s+\S+|system\s*:/i;
const WO_IN_TEXT = /\b\d{2,6}-\d{1,3}\b|\bWO\s*#?\s*\d{2,6}\b/i;

function incoming(m) {
  const inbox = HQ().getSheetByName('WhatsApp Inbox');
  const ids = inbox.getRange('D2:D').getValues().flat();
  if (ids.indexOf(m.id) !== -1) return { queued: 0 };
  let note = m.mediaNote || '';
  if (m.media) { try { note = saveMedia(m); } catch (err) { note = 'Save failed: ' + err; } }
  const inGroup = m.isGroup && m.chat === prop('GROUP_ID');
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
  if (wo && CHANGE_WORDS.test(raw)) {                                // quiet handoff, no group message
    const first = raw.slice(0, 80);
    const text = unsafeReasons(first, [wo]).length ? '(hidden)' : first;
    handoff('Task Master', 'Job message in the group', wo, 'Message in the Floor 1 group about WO ' + wo + ': "' + text + '". Nothing was changed. Ask an admin in HQ to update the Full Turns bot if needed.', [wo]);
    return 'Quiet handoff to Task Master';
  }
  return 'Logged only';
}
function repost(wo) {
  let jobs, workers;
  try { jobs = trackerJobs(); workers = trackerWorkers(); } catch (e) { return 'tracker unreadable'; }
  const keys = Object.keys(jobs.byKey).filter(k => jobs.byKey[k].wo === wo);
  if (keys.length !== 1) { handoff('Task Master', 'WhatsApp post held: not one tracker row', wo, 'An admin asked to post WO ' + wo + ' but it is not exactly one row in the tracker.', [wo]); return 'mismatch'; }
  const j = jobs.byKey[keys[0]];
  const prev = j.state === 'open' ? { worker: '', state: 'open' } : { worker: j.worker, state: 'open' };
  const post = buildPost(prev, j, { workers: workers });
  if (!post) return 'nothing to post';
  post.why = 'Admin asked to re-post';
  return gate(post);
}

/* ============================== outbox ============================== */
function outbox() {
  const group = prop('GROUP_ID');
  if (postingMode() !== 'ON' || !/@g\.us$/.test(group)) return { rows: [], group: group };
  const sh = HQ().getSheetByName('WhatsApp Outbox');
  const rows = sh.getDataRange().getValues();
  const out = [];
  for (let i = 1; i < rows.length && out.length < 5; i++) {
    const r = rows[i];
    if (r[7] !== 'Auto (safety-checked)' || r[8] !== 'Waiting') continue;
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
  return { rows: out, group: group };
}
function markSent(d) {
  const sh = HQ().getSheetByName('WhatsApp Outbox');
  sh.getRange(d.row, 9, 1, 4).setValues([[d.ok ? 'Sent' : 'Failed', d.ok ? fmt(new Date()) : '', d.id || '', d.error || '']]);
  if (d.ok) audit('WhatsApp', '', 'Sent to the Floor 1 group', sh.getRange(d.row, 5).getValue(), 'Outbox row ' + d.row);
  else redFlag('WhatsApp send failed', '', 'Outbox row ' + d.row + ': ' + (d.error || 'unknown error'), 'Medium');
  return { ok: true };
}

/* ============================== status, media, setup ============================== */
function setStatus(d) {
  const sh = HQ().getSheetByName('Config');
  const rows = sh.getDataRange().getValues();
  const val = d.status + ' @ ' + fmt(new Date());
  for (let i = 0; i < rows.length; i++) if (rows[i][0] === 'whatsapp_bot_status') { sh.getRange(i + 1, 2).setValue(val); return; }
  sh.appendRow(['whatsapp_bot_status', val]);
}
function saveMedia(m) {
  const ext = m.fileName && m.fileName.indexOf('.') !== -1 ? '' : '.' + ((m.mime || 'application/octet-stream').split('/')[1] || 'bin').split(';')[0];
  const name = Utilities.formatDate(new Date(), TZ, 'yyyyMMdd-HHmmss') + '_' + idDigits(m.fromJid || m.from) + '_' + (m.fileName || m.type + ext);
  const blob = Utilities.newBlob(Utilities.base64Decode(m.media), m.mime || 'application/octet-stream', name);
  const fid = prop('UPLOAD_FOLDER_ID');
  return (fid ? DriveApp.getFolderById(fid).createFile(blob) : DriveApp.createFile(blob)).getUrl();
}

/** Run once from the editor. Logs which tracker and group are set, and every tracker id ever opened (test 16). */
function setup() {
  HQ().getName(); DriveApp.getRootFolder();
  const p = P();
  if (!prop('SCRIPT_KEY')) p.setProperty('SCRIPT_KEY', Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, ''));
  if (!prop('UPLOAD_FOLDER_ID')) p.setProperty('UPLOAD_FOLDER_ID', '1fQdUn7freAuZ4HL6Q83QHEycQzDnk2de');
  if (!ScriptApp.getProjectTriggers().some(t => t.getHandlerFunction() === 'trackerTick')) ScriptApp.newTrigger('trackerTick').timeBased().everyMinutes(1).create();
  Logger.log('TRACKER_ID: ' + (prop('TRACKER_ID') || '(not set)') + (prop('TRACKER_ID') ? ' = "' + readTrackerTab(null) + '"' : ''));
  Logger.log('GROUP_ID: ' + (prop('GROUP_ID') || '(not set)') + ' | ADMINS: ' + Object.values(admins()).join(', ') + ' | Posting: ' + postingMode());
  Logger.log('Trackers ever opened by this script: ' + (prop('TRACKERS_OPENED') || 'none'));
  Logger.log('SCRIPT_KEY for Railway: ' + prop('SCRIPT_KEY'));
  if (prop('TRACKER_ID')) Logger.log('First tracker read: ' + trackerTick());
}
