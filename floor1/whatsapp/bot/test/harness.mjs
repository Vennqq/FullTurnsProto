// A small fake of the Google Apps Script services, enough to run apps-script/Code.gs in Node.
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const CODE_PATH = path.join(here, '..', 'apps-script', 'Code.gs');

class Sheet {
  constructor(name, rows) { this.name = name; this.rows = rows.map(r => r.slice()); }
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
      sh.rows[a - 1 + i][c - 1 + j] = v; }));
    return {
      getValues: get, getDisplayValues: () => get().map(r => r.map(String)),
      setValues: set, setValue: v => set([[v]]), getValue: () => get()[0][0],
    };
  }
  appendRow(r) { this.rows.push(r.slice()); }
  getLastRow() { return this.rows.length; }
}
class Book {
  constructor(tabs) { this.tabs = {}; for (const [k, v] of Object.entries(tabs)) this.tabs[k] = new Sheet(k, v); }
  getSheetByName(n) { return this.tabs[n] || null; }
  insertSheet(n) { this.tabs[n] = new Sheet(n, []); return this.tabs[n]; }
  getName() { return 'fake'; }
}

export function makeEnv({ group = '120363000000000001@g.us', admins = { '15550000001': 'David' }, mode = 'ON', tracker, workers } = {}) {
  const hq = new Book({
    'Config': mode === null ? [['Key', 'Value']] : [['Key', 'Value'], ['WHATSAPP_POSTING', mode]],
    'Audit Log': [['Time', 'Actor', 'Record Type', 'Record ID', 'Field', 'Old', 'New', 'Note']],
    'Red Flags': [['Date', 'Type', 'Record', 'Detail', 'Severity', 'Resolved', 'Notes']],
    'Handoffs': [['Handoff ID', 'Time', 'From', 'To', 'Type', 'Reference', 'Payload', 'Status', 'Processed At', 'Result']],
    'WhatsApp Inbox': [['Received At', 'From', 'Name', 'Message ID', 'Type', 'Text', 'Chat', 'Reply', 'Status', 'Handled By', 'Notes']],
    'WhatsApp Outbox': [['Msg ID', 'Created At', 'To', 'To Name', 'Text', 'Reference', 'Created By', 'Approval', 'Status', 'Sent At', 'WA Id', 'Error', 'Mentions']],
    'WhatsApp Contacts': [['WhatsApp ID', 'Name', 'Role', 'Last', 'Window', 'Notes']],
  });
  const tr = new Book({
    'Work Orders': [['WO #', 'Date Received', 'Client', 'Property Address', 'Unit', 'Scope of Work', 'Trade', 'Assigned Worker', 'Assigned By', 'Status', 'Scheduled Date', 'Completed Date', 'Posted', 'Invoice #', 'Email', 'Notes', 'Bot Notes'], ...(tracker || [])],
    'Workers': [['Worker', 'Trade', 'WhatsApp / Phone', 'Active'], ...(workers || [['Luis', 'Paint', '', 'TRUE'], ['Bryan', 'Paint', '', 'TRUE']])],
    'Bot Log': [['Time', 'Source', 'WO #', 'Client', 'What happened', 'Details']],
  });
  const props = { SCRIPT_KEY: 'k' };
  const pad = n => String(n).padStart(2, '0');
  const ctx = {
    console,
    SpreadsheetApp: { getActive: () => hq, openById: id => (id.startsWith('1JRS') ? tr : hq) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = String(v); } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, waitLock: () => {}, releaseLock: () => {} }) },
    Utilities: { formatDate: (d, tz, f) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`.slice(0, f.length > 10 ? 16 : 10), getUuid: () => 'u' },
    ContentService: { createTextOutput: t => ({ setMimeType: () => t }), MimeType: { JSON: 'json' } },
  };
  let src = fs.readFileSync(CODE_PATH, 'utf8')
    .replace("const GROUP_ID = '';", `const GROUP_ID = ${JSON.stringify(group)};`)
    .replace(/const ADMINS = \{[\s\S]*?\n\};/, `const ADMINS = ${JSON.stringify(admins)};`);
  vm.createContext(ctx);
  vm.runInContext(src + '\n;globalThis.__api = { incoming, outbox, trackerTick, gate, unsafeReasons, buildPost, streetOnly, postingMode };', ctx);
  const api = ctx.__api;
  return {
    api, hq, tr, props,
    tab: n => hq.getSheetByName(n).rows,
    outboxRows: () => hq.getSheetByName('WhatsApp Outbox').rows.slice(1),
    audit: () => hq.getSheetByName('Audit Log').rows.slice(1),
    flags: () => hq.getSheetByName('Red Flags').rows.slice(1),
    handoffs: () => hq.getSheetByName('Handoffs').rows.slice(1),
    setJob: (wo, cols) => {
      const rows = tr.getSheetByName('Work Orders').rows;
      let r = rows.find(x => x[0] === wo);
      if (!r) { r = [wo, '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '']; rows.push(r); }
      const idx = { address: 3, unit: 4, scope: 5, worker: 7, status: 9, notes: 15, botNotes: 16 };
      for (const [k, v] of Object.entries(cols)) r[idx[k]] = v;
    },
    botLog: (wo, what = 'changed') => tr.getSheetByName('Bot Log').rows.push(['12/10/2026, 12:00:00', 'sheet', wo, 'Client', what, '']),
    setMode: m => { hq.getSheetByName('Config').rows[1][1] = m; },
  };
}
