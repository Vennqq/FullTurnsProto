// A small fake of the Google Apps Script services, enough to run apps-script/Code.gs in Node.
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const CODE_PATH = path.join(here, '..', 'apps-script', 'Code.gs');

/** Like Google Sheets: a leading ' marks plain text and is not part of the value. */
const sheetValue = v => typeof v === 'string' && v[0] === "'" ? v.slice(1) : v;
/** HQ also types values like Sheets does: "Dec 10, 2026" becomes a Date (the record-tab bug of Dec 11). */
const typedValue = v => typeof v === 'string' && /^[A-Z][a-z]{2} \d{1,2}, \d{4}$/.test(v) ? new Date(v + ' 01:00') : sheetValue(v);
class Sheet {
  constructor(name, rows, typed) { this.name = name; this.rows = rows.map(r => r.slice()); this.val = typed ? typedValue : sheetValue; }
  width() { return Math.max(1, ...this.rows.map(r => r.length)); }
  getDataRange() { return this.getRange(1, 1, Math.max(this.rows.length, 1), this.width()); }
  getRange(a, c, nr = 1, nc = 1) {
    if (typeof a === 'string') {                     // only "D2:D" style is used
      const col = a.charCodeAt(0) - 64; const start = Number(a.slice(1).split(':')[0]);
      return this.getRange(start, col, Math.max(this.rows.length - start + 1, 0), 1);
    }
    const sh = this;
    const get = () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => {
      const v = (sh.rows[a - 1 + i] || [])[c - 1 + j]; return v === undefined ? '' : v; }));
    const set = vals => vals.forEach((row, i) => row.forEach((v, j) => {
      while (sh.rows.length < a + i) sh.rows.push([]);
      sh.rows[a - 1 + i][c - 1 + j] = sh.val(v); }));
    return {
      getValues: get, getDisplayValues: () => get().map(r => r.map(String)),
      setValues: set, setValue: v => set([[v]]), getValue: () => get()[0][0],
    };
  }
  appendRow(r) { this.rows.push(r.map(this.val)); }
  getLastRow() { return this.rows.length; }
}
class Book {
  constructor(tabs, typed) { this.typed = !!typed; this.tabs = {}; for (const [k, v] of Object.entries(tabs)) this.tabs[k] = new Sheet(k, v, typed); }
  getSheetByName(n) { return this.tabs[n] || null; }
  insertSheet(n) { this.tabs[n] = new Sheet(n, [], this.typed); return this.tabs[n]; }
  getSpreadsheetTimeZone() { return 'America/New_York'; }
  getName() { return 'fake'; }
}

export const TEST_COPY = 'TEST-COPY-of-tracker';
export const REAL_TRACKER = '1JRS7ol5chi1uywz4g7IIvu-0yHuV7fzFXoeJ-eNr6s8';
export const GROUP = '120363000000000001@g.us';
export const ADMINS = { Adrian: '15550000001', Venn: '15550000002', David: '15550000003' };

/** Floor 1 HQ "Work Orders" (A to V; the code adds W "Suggestion"). */
export const HQ_WO_HEAD = ['WO#', 'Client', 'Property Address', 'Unit', 'Scope of Work', 'Date Received', 'Scheduled Date', 'Date Started', 'Date Finished', 'Assigned Workers', 'Status', 'Docs Status', 'Invoice #', 'Invoice Status', 'Amount', 'Drive Folder', 'WO Form', 'Calendar Event ID', 'Source Email ID', 'Notes', 'Last Updated', 'Updated By'];
export const HQC = { wo: 0, client: 1, address: 2, unit: 3, started: 7, finished: 8, workers: 9, status: 10, docs: 11, folder: 15, updated: 20, by: 21, suggest: 22 };
export function hqRow(f) { const r = Array(22).fill(''); for (const [k, v] of Object.entries(f)) r[HQC[k]] = v; return r; }

/** suggest: true sets SUGGEST_TRACKER_ID = the real tracker (a second fake book, with a read and write trap). */
export function makeEnv({ mode = 'ON', workers, safePhrases = '', admins = ADMINS, group = GROUP, finished = true, hqWorkOrders, suggest = false } = {}) {
  const config = [['Key', 'Value']];
  if (mode !== null) config.push(['WHATSAPP_POSTING', mode]);
  if (safePhrases) config.push(['SAFE_PHRASES', safePhrases]);
  const hq = new Book({
    'Config': config,
    'Audit Log': [['Time', 'Actor', 'Record Type', 'Record ID', 'Field', 'Old', 'New', 'Note']],
    'Red Flags': [['Date', 'Type', 'Record', 'Detail', 'Severity', 'Resolved', 'Notes']],
    'Handoffs': [['Handoff ID', 'Time', 'From', 'To', 'Type', 'Reference', 'Payload', 'Status', 'Processed At', 'Result']],
    'WhatsApp Inbox': [['Received At', 'From', 'Name', 'Message ID', 'Type', 'Text', 'Chat', 'Result', 'Status', 'Handled By', 'Notes']],
    'WhatsApp Outbox': [['Msg ID', 'Created At', 'To', 'To Name', 'Text', 'Reference', 'Created By', 'Approval', 'Status', 'Sent At', 'WA Id', 'Error', 'Extra']],
    'WhatsApp Contacts': [['Phone', 'LID', 'Name', 'Role', 'Last Seen', 'Notes']],
    'Work Orders': [HQ_WO_HEAD, ...(hqWorkOrders || [])],
    'Job Suggestions Queue': [['Time', 'Client', 'Property Address', 'Unit', 'Trade', 'Scope', 'Email link', 'From', 'Sure', 'Sender email', 'Gmail thread id', 'Status', 'Result']],
  }, true);                                                       // HQ behaves like Sheets: typed values become dates
  const WO_HEAD = ['WO #', 'Date Received', 'Client', 'Property Address', 'Unit', 'Scope of Work', 'Trade', 'Assigned Worker', 'Assigned By', 'Status', 'Scheduled Date', 'Completed Date', 'Posted to WhatsApp', 'Invoice #', 'Email', 'Notes', 'Bot Notes'];
  const tr = new Book({
    'Work Orders': [['WO #', 'Date Received', 'Client', 'Property Address', 'Unit', 'Scope of Work', 'Trade', 'Assigned Worker', 'Assigned By', 'Status', 'Scheduled Date', 'Completed Date', 'Posted to WhatsApp', 'Invoice #', 'Email', 'Notes', 'Bot Notes']],
    'Workers': [['Worker', 'Trade', 'WhatsApp / Phone', 'Active'], ...(workers || [['Luis', 'Paint', '14105550101', 'TRUE'], ['Bryan', 'Paint', '14105550102', 'TRUE'], ['Joseffa', 'Cleaning', '14105550103', 'TRUE'], ['Old Guy', 'Paint', '', 'FALSE']])],
    'Bot Log': [['Time', 'Source', 'WO #', 'Client', 'What happened', 'Details']],
    'GC Reports': [['Time', 'Worker', 'Report', 'WO #', 'Client', 'Property Address', 'Unit', 'Sure', 'Said', 'Bot status', 'Bot time']],
    'Job Suggestions': [['Time', 'Client', 'Property Address', 'Unit', 'Trade', 'Scope', 'Email link', 'From', 'Sure', 'Bot status', 'Bot time']],
  });
  if (finished) tr.tabs['Finished'] = new Sheet('Finished', [WO_HEAD]);
  // the REAL tracker: same tabs; Floor 1 may only read Work Orders + Finished and append to Job Suggestions there
  const real = new Book({ 'Work Orders': [WO_HEAD], 'Finished': [WO_HEAD],
    'Workers': [['Worker', 'Trade', 'WhatsApp / Phone', 'Active']], 'Bot Log': [['Time', 'Source', 'WO #', 'Client', 'What happened', 'Details']],
    'GC Reports': [['Time', 'Worker', 'Report', 'WO #', 'Client', 'Property Address', 'Unit', 'Sure', 'Said', 'Bot status', 'Bot time']],
    'Job Suggestions': [['Time', 'Client', 'Property Address', 'Unit', 'Trade', 'Scope', 'Email link', 'From', 'Sure', 'Bot status', 'Bot time']] });
  const realTabsUsed = [];
  const realGet = real.getSheetByName.bind(real);
  real.getSheetByName = n => { if (realTabsUsed.indexOf(n) === -1) realTabsUsed.push(n); return realGet(n); };
  const opened = [], trackerWrites = [];
  for (const sh of [...Object.values(tr.tabs), ...Object.values(real.tabs)]) {                     // trap: any write to the tracker is recorded...
    const realAppend = sh.appendRow.bind(sh);                          // ...except appending ONE 9-cell row (A to I) to GC Reports / Job Suggestions
    const book = Object.values(real.tabs).includes(sh) ? 'REAL ' : '';
    sh.appendRow = r => ((book ? sh.name === 'Job Suggestions' : (sh.name === 'GC Reports' || sh.name === 'Job Suggestions')) && r.length === 9 && r.every(v => typeof v === 'string')) ? realAppend(r) : trackerWrites.push(book + sh.name + ': appendRow');
    const gr = sh.getRange.bind(sh);
    sh.getRange = (...a) => { const r = gr(...a); return { ...r, setValues: () => trackerWrites.push(book + sh.name + ': setValues'), setValue: () => trackerWrites.push(book + sh.name + ': setValue') }; };
  }
  const props = { SCRIPT_KEY: 'k', TRACKER_ID: TEST_COPY, GROUP_ID: group, ...(suggest ? { SUGGEST_TRACKER_ID: REAL_TRACKER } : {}),
    ADMINS: Object.entries(admins).map(([n, p]) => n + ':' + p).join(', ') };
  let trackerBroken = false, realBroken = false;
  const logs = [], mails = [];
  const triggers = [{ fn: 'trackerTick', every: 1, getHandlerFunction: () => 'trackerTick' }];   // what the Dec 11 setup() installed
  const pad = n => String(n).padStart(2, '0');
  // fake Drive: files live in folders by id
  const drive = { files: {}, n: 0 };
  const mkFile = (blob, folder) => { const id = 'file' + (++drive.n); const f = { id, name: blob.name, folder,
    getId: () => id, getUrl: () => 'https://drive.google.com/file/d/' + id + '/view', moveTo: fo => { f.folder = fo.id; return f; } }; drive.files[id] = f; return f; };
  const folderObj = id => ({ id, createFile: b => mkFile(b, id) });
  const ctx = {
    console,
    SpreadsheetApp: {
      getActive: () => hq,
      openById: id => {
        if (id === TEST_COPY || id === REAL_TRACKER) { opened.push(id); if (trackerBroken || (realBroken && id === REAL_TRACKER)) throw new Error('timeout'); }
        return id === TEST_COPY ? tr : (id === REAL_TRACKER ? real : hq);
      },
    },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = String(v); } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, waitLock: () => {}, releaseLock: () => {} }) },
    Utilities: { formatDate: (d, tz, f) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`.slice(0, f.length > 10 ? 16 : 10), getUuid: () => 'u', newBlob: (data, mime, name) => ({ name, mime }), base64Decode: s => s },
    DriveApp: { getFolderById: id => folderObj(id), createFile: b => mkFile(b, 'root'), getFileById: id => { if (!drive.files[id]) throw new Error('no file'); return drive.files[id]; }, getRootFolder: () => folderObj('root') },
    ContentService: { createTextOutput: t => ({ setMimeType: () => t }), MimeType: { JSON: 'json' } },
    Logger: { log: m => logs.push(String(m)) },
    ScriptApp: {
      getProjectTriggers: () => triggers.slice(),
      deleteTrigger: t => { const i = triggers.indexOf(t); if (i !== -1) triggers.splice(i, 1); },
      newTrigger: fn => ({ timeBased: () => ({ everyMinutes: m => ({ create: () => { const t = { fn, every: m, getHandlerFunction: () => fn }; triggers.push(t); return t; } }) }) }),
    },
    MailApp: { sendEmail: (to, subject, body) => { if (!to) throw new Error('Invalid argument: recipient'); mails.push({ to, subject, body }); } },
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(CODE_PATH, 'utf8') +
    '\n;globalThis.__api = { incoming, outbox, trackerTick, gate, unsafeReasons, postingMode, syncMembers, streetOnly, appendTrackerRow, setStatus, markSent, readTrackerTab, setup, jobSuggestionsTick, checkFullTurnsBot, testFullTurnsAlert };', ctx);
  const api = ctx.__api;
  const cols = { wo: 0, client: 2, address: 3, unit: 4, scope: 5, trade: 6, worker: 7, status: 9, scheduled: 10, completed: 11, notes: 15, botNotes: 16 };
  const wo = tr.getSheetByName('Work Orders').rows;
  const fin = () => tr.getSheetByName('Finished').rows;
  let n = 0;
  const env = {
    api, hq, tr, real, realTabsUsed, props, opened, trackerWrites, drive,
    logs, mails, triggers, breakReal: v => { realBroken = v; },
    /** Adrian's "Bot Status" tab in the real tracker: B2 = last check (ms), B3 = problem text */
    botStatus: (last, problem = '') => { real.tabs['Bot Status'] = new Sheet('Bot Status', [['Key', 'Value'], ['Last check', last], ['Problem', problem]]);
      const sh = real.tabs['Bot Status']; const gr = sh.getRange.bind(sh);
      sh.appendRow = () => trackerWrites.push('REAL Bot Status: appendRow');
      sh.getRange = (...a) => { const r = gr(...a); return { ...r, setValues: () => trackerWrites.push('REAL Bot Status: setValues'), setValue: () => trackerWrites.push('REAL Bot Status: setValue') }; }; },
    realSuggestions: () => real.tabs['Job Suggestions'].rows.slice(1),
    /** add a row to the REAL tracker's Work Orders (or Finished) */
    addRealRow: (f, tab = 'Work Orders') => { const r = Array(17).fill(''); for (const [k, v] of Object.entries(f)) r[cols[k]] = v; real.tabs[tab].rows.push(r); },
    hqWO: () => hq.getSheetByName('Work Orders').rows,
    inFolder: id => Object.values(drive.files).filter(f => f.folder === id),
    /** a message sent straight to the bot (not the group) */
    dm: (from, text, extra = {}) => api.incoming({ id: 'm' + (++n), chat: from + '@s.whatsapp.net', isGroup: false,
      from: String(from), fromJid: from + '@s.whatsapp.net', name: 'x', type: 'text', text, ...extra }),
    breakTracker: v => { trackerBroken = v; },
    outboxRows: () => hq.getSheetByName('WhatsApp Outbox').rows.slice(1),
    posts: () => hq.getSheetByName('WhatsApp Outbox').rows.slice(1).map(r => r[4]),
    audit: () => hq.getSheetByName('Audit Log').rows.slice(1),
    flags: () => hq.getSheetByName('Red Flags').rows.slice(1),
    handoffs: () => hq.getSheetByName('Handoffs').rows.slice(1),
    contacts: () => hq.getSheetByName('WhatsApp Contacts').rows.slice(1),
    /** add a full row (index returned) */
    addRow: f => { const r = Array(17).fill(''); for (const [k, v] of Object.entries(f)) r[cols[k]] = v; wo.push(r); return wo.length - 1; },
    /** edit cells of row i */
    edit: (i, f) => { for (const [k, v] of Object.entries(f)) wo[i][cols[k]] = v; },
    removeRow: i => wo.splice(i, 1),
    /** copy row i of Work Orders to Finished (the Full Turns bot moves a done job) */
    copyToFinished: i => { fin().push(wo[i].slice()); return fin().length - 1; },
    finished: fin,
    gcRows: () => tr.getSheetByName('GC Reports').rows.slice(1),
    suggestions: () => tr.getSheetByName('Job Suggestions').rows.slice(1),
    queueRows: () => hq.getSheetByName('Job Suggestions Queue').rows.slice(1),
    /** what the Email Manager writes into HQ "Job Suggestions Queue" */
    queue: f => hq.getSheetByName('Job Suggestions Queue').rows.push([f.time || '2026-12-10 10:00', f.client || '', f.address || '', f.unit || '', f.trade || '', f.scope || '',
      f.link === undefined ? 'https://mail.google.com/mail/u/0/#inbox/abc123' : f.link, f.from || '', f.sure || 'yes', f.sender || '', f.thread === undefined ? 't1' : f.thread, 'New', '']),
    snapshot: () => JSON.stringify(Object.fromEntries(Object.entries(tr.tabs).filter(([k]) => k !== 'GC Reports' && k !== 'Job Suggestions').map(([k, v]) => [k, v.rows]))),
    tick: () => api.trackerTick(),
    settle: () => { api.trackerTick(); return api.trackerTick(); },     // a change must be seen on two reads
    config: k => (hq.getSheetByName('Config').rows.find(x => x[0] === k) || [])[1],
    setConfig: (k, v) => { const c = hq.getSheetByName('Config').rows; const r = c.find(x => x[0] === k); if (r) r[1] = v; else c.push([k, v]); },
    setMode: m => { const c = hq.getSheetByName('Config').rows; const r = c.find(x => x[0] === 'WHATSAPP_POSTING'); if (r) r[1] = m; else c.push(['WHATSAPP_POSTING', m]); },
    /** a group message. from = phone digits or 'NNN@lid'. */
    say: (from, text, extra = {}) => api.incoming({ id: 'm' + (++n), chat: group, isGroup: true, groupName: 'Floor 1 TEST',
      from: String(from).split('@')[0], fromJid: String(from).includes('@') ? from : from + '@s.whatsapp.net', name: 'x', type: 'text', text, ...extra }),
  };
  // group members: everyone shows up with a hidden @lid id; Venn only by lid in messages
  api.syncMembers({ group, participants: [
    { id: '90000000000001@lid', phoneNumber: ADMINS.Adrian + '@s.whatsapp.net' },
    { id: '90000000000002@lid', phoneNumber: ADMINS.Venn + '@s.whatsapp.net' },
    { id: ADMINS.David + '@s.whatsapp.net' },
    { id: '90000000000101@lid', phoneNumber: '14105550101@s.whatsapp.net' },
    { id: '90000000000102@lid', phoneNumber: '14105550102@s.whatsapp.net' },
    { id: '90000000000103@lid', phoneNumber: '14105550103@s.whatsapp.net' },
    { id: '90000000000999@lid', phoneNumber: '14105550999@s.whatsapp.net' },
  ] });
  return env;
}
