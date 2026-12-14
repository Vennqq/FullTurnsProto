// Floor 1 WhatsApp Manager bot
// Links to a spare WhatsApp account (like WhatsApp Web) and connects it to the
// "00 Floor 1 HQ" sheet through the Floor 1 Apps Script.
//
// Environment variables (Railway > Variables):
//   SCRIPT_URL   Apps Script web app URL (ends in /exec)
//   SCRIPT_KEY   shared secret, same as the Apps Script's SCRIPT_KEY property
//   PAGE_KEY     secret for the /qr link page (any random text)
//   PAIR_PHONE   optional: spare number, digits only with country code, to link by 8-letter code instead of QR
//   AUTH_DIR     optional: where the login is kept (default /data/auth – mount a Railway volume at /data)
//   GROUP_ID     REQUIRED to send anything: the ONE group Floor 1 may post in (must equal GROUP_ID in Code.gs)
//
// Safety (code, not instructions): the bot only ever sends to GROUP_ID, never a DM, never creates groups,
// and runs the same final filter as the Apps Script right before every send.

import makeWASocket, {
  useMultiFileAuthState, DisconnectReason, downloadMediaMessage,
  fetchLatestBaileysVersion, Browsers, isJidGroup,
} from 'baileys';
import http from 'node:http';
import QRCode from 'qrcode';
import pino from 'pino';
import { unsafeReasons } from './safety.js';

const {
  SCRIPT_URL, SCRIPT_KEY, PAGE_KEY = '', PAIR_PHONE = '',
  AUTH_DIR = '/data/auth', PORT = 8080, GROUP_ID = '',
} = process.env;
const log = pino({ level: 'info' });
const MAX_MEDIA = 20 * 1024 * 1024;          // 20 MB per file sent to Drive (was 8 MB; raised Dec 13 so short videos fit)
const OUTBOX_EVERY_MS = 60 * 1000;           // check approved messages every minute
const sleep = ms => new Promise(r => setTimeout(r, ms));
/** Is this message for the bot? It tags the bot, or replies to one of the bot's messages. */
function toBot(msg) {
  const mine = [sock?.user?.id, sock?.user?.lid].filter(Boolean).map(j => String(j).split(':')[0].split('@')[0]);
  const ctx = Object.values(unwrap(msg)).find(v => v && v.contextInfo)?.contextInfo;
  if (!ctx) return false;
  const d = j => String(j || '').split(':')[0].split('@')[0];
  return (ctx.mentionedJid || []).some(j => mine.includes(d(j))) || (ctx.participant && mine.includes(d(ctx.participant)));
}

let sock = null;
let lastQr = '';
let pairCode = '';
let status = 'starting';

/* ---------------- Apps Script bridge ---------------- */
async function script(action, data = {}) {
  const res = await fetch(`${SCRIPT_URL}?key=${encodeURIComponent(SCRIPT_KEY)}&action=${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
    redirect: 'follow',
  });
  const text = await res.text();
  try { return JSON.parse(text); } catch { throw new Error(`Script answered: ${text.slice(0, 200)}`); }
}

/* ---------------- helpers ---------------- */
const phoneOf = jid => (jid || '').split('@')[0].split(':')[0];
function realJid(key) {
  // v7 may give a privacy id (@lid); prefer the phone-number form when WhatsApp sends it
  const alt = key.participantAlt || key.remoteJidAlt;
  if (alt && alt.endsWith('@s.whatsapp.net')) return alt;
  return key.participant || key.remoteJid;
}
function unwrap(msg) {
  let m = msg.message || {};
  if (m.ephemeralMessage) m = m.ephemeralMessage.message;
  if (m.viewOnceMessage) m = m.viewOnceMessage.message;
  if (m.viewOnceMessageV2) m = m.viewOnceMessageV2.message;
  if (m.documentWithCaptionMessage) m = m.documentWithCaptionMessage.message;
  return m || {};
}
function describe(m) {
  if (m.conversation) return { type: 'text', text: m.conversation };
  if (m.extendedTextMessage) return { type: 'text', text: m.extendedTextMessage.text };
  if (m.imageMessage) return { type: 'image', text: m.imageMessage.caption || '', mime: m.imageMessage.mimetype };
  if (m.videoMessage) return { type: 'video', text: m.videoMessage.caption || '', mime: m.videoMessage.mimetype };
  if (m.documentMessage) return { type: 'document', text: m.documentMessage.caption || m.documentMessage.fileName || '', mime: m.documentMessage.mimetype, fileName: m.documentMessage.fileName };
  if (m.audioMessage) return { type: 'audio', text: '', mime: m.audioMessage.mimetype };
  if (m.locationMessage) return { type: 'location', text: `Location: ${m.locationMessage.degreesLatitude},${m.locationMessage.degreesLongitude}` };
  if (m.contactMessage) return { type: 'contact', text: m.contactMessage.displayName || '' };
  return null;
}

/* ---------------- finding the group while GROUP_ID is not set ---------------- */
const GROUP_SET = /^\d{5,30}(-\d+)?@g\.us$/.test(GROUP_ID);
const groupsLogged = new Set();
/** Logs a group's id and name once (never text, sender or media). Ignores DMs. */
async function noteGroup(chat) {
  if (!isJidGroup(chat) || groupsLogged.has(chat)) return;
  groupsLogged.add(chat);
  let name = '';
  try { name = (await sock.groupMetadata(chat)).subject || ''; } catch {}
  log.info({ group: chat, name }, 'GROUP_ID not set: group seen (put this id in GROUP_ID if it is the Floor 1 group)');
}
async function listGroups() {
  try {
    const all = await sock.groupFetchAllParticipating();
    for (const g of Object.values(all || {})) { groupsLogged.add(g.id); log.info({ group: g.id, name: g.subject || '' }, 'GROUP_ID not set: this number is in group'); }
  } catch (e) { log.error({ err: e.message }, 'could not list groups'); }
}

/* ---------------- incoming ---------------- */
async function onMessage(msg) {
  if (!msg.message || msg.key.fromMe) return;
  const chat = msg.key.remoteJid;
  if (!chat || chat === 'status@broadcast' || chat.endsWith('@newsletter')) return;

  // ONE group only, checked FIRST: every other chat (DMs, other groups) is dropped here, before anything
  // reaches the sheet. No Inbox row, no media download, no Drive file.
  if (!GROUP_SET) { await noteGroup(chat); return; }   // GROUP_ID not set yet: log group id + name only
  if (chat !== GROUP_ID) return;

  const m = unwrap(msg);
  const d = describe(m);
  if (!d) return;

  const isGroup = isJidGroup(chat);
  const sender = realJid(msg.key);
  let groupName = '';
  if (isGroup) { try { groupName = (await sock.groupMetadata(chat)).subject; } catch {} }

  const payload = {
    id: msg.key.id,
    chat,
    isGroup,
    groupName,
    from: phoneOf(sender),
    fromJid: msg.key.participant || msg.key.remoteJid,
    fromAlt: msg.key.participantAlt || msg.key.remoteJidAlt || sender,
    name: msg.pushName || '',
    type: d.type,
    text: d.text,
    mime: d.mime || '',
    fileName: d.fileName || '',
    time: Number(msg.messageTimestamp) * 1000 || Date.now(),
    toBot: isGroup ? toBot(msg) : false,
  };

  if (['image', 'video', 'document', 'audio'].includes(d.type)) {
    try {
      const buf = await downloadMediaMessage(msg, 'buffer', {}, { logger: log, reuploadRequest: sock.updateMediaMessage });
      if (buf.length <= MAX_MEDIA) payload.media = buf.toString('base64');
      else payload.mediaNote = `File too large (${Math.round(buf.length / 1e6)} MB) – ask sender to upload to Drive`;
    } catch (e) { payload.mediaNote = 'Download failed: ' + e.message; }
  }

  let ans;
  try { ans = await script('incoming', payload); }
  catch (e) { log.error({ err: e.message }, 'sheet logging failed'); return; }

  // Nothing is ever sent from here. Replies are queued by the Apps Script (after its safety gate)
  // and go out through sendOutbox(), which only sends to GROUP_ID.
  if (ans && ans.queued > 0) setTimeout(() => sendOutbox().catch(e => log.error(e, 'outbox')), 2000);
}

/* ---------------- outbox: one group only, filtered again right before sending ---------------- */
let sending = false;
async function sendOutbox() {
  if (status !== 'connected' || sending) return;
  if (!GROUP_ID || !GROUP_ID.endsWith('@g.us')) { log.warn('GROUP_ID not set: nothing will be sent'); return; }
  sending = true;
  try {
    let ans;
    try { ans = await script('outbox'); } catch (e) { log.error({ err: e.message }, 'outbox read failed'); return; }
    if (ans.group && ans.group !== GROUP_ID) { log.error('GROUP_ID in Railway and Code.gs differ: sending nothing'); return; }
    for (const r of ans.rows || []) {
      const result = { row: r.row, ok: false, id: '', error: '' };
      try {
        if (r.to !== GROUP_ID) throw new Error('Blocked: not the Floor 1 group');
        const reasons = unsafeReasons(r.text, r.allowed);
        if (reasons.length) throw new Error('Blocked by safety filter: ' + reasons.join(', '));
        // mentions are swapped in only after the filter: "@Luis" becomes the id the group uses for Luis
        let text = r.text; const jids = [];
        for (const m of r.mentions || []) {
          const jid = String(m.jid || '');
          if (!/^\d{5,20}@(lid|s\.whatsapp\.net)$/.test(jid) || !m.name || !text.includes('@' + m.name)) continue;
          text = text.split('@' + m.name).join('@' + jid.split('@')[0]); jids.push(jid);
        }
        const sent = await sock.sendMessage(GROUP_ID, { text, mentions: jids });
        result.ok = true; result.id = sent?.key?.id || '';
      } catch (e) { result.error = e.message; }
      await script('sent', result).catch(e => log.error({ err: e.message }, 'could not mark sent'));
      await sleep(4000 + Math.random() * 4000);   // one message per update, a few seconds apart
    }
  } finally { sending = false; }
}

/* ---------------- group members → HQ "WhatsApp Contacts" (phone + LID) ---------------- */
async function syncMembers() {
  if (status !== 'connected' || !GROUP_ID) return;
  try {
    const meta = await sock.groupMetadata(GROUP_ID);
    const participants = meta.participants.map(p => ({ id: p.id, lid: p.lid, phoneNumber: p.phoneNumber, jid: p.jid }));
    await script('members', { group: GROUP_ID, participants });
  } catch (e) { log.error({ err: e.message }, 'member sync failed'); }
}

/* ---------------- connection ---------------- */
async function start() {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: undefined }));
  sock = makeWASocket({
    auth: state,
    version,
    logger: pino({ level: 'warn' }),
    browser: Browsers.ubuntu('Floor 1'),
    markOnlineOnConnect: false,
    syncFullHistory: false,
  });
  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async u => {
    if (u.qr) {
      lastQr = u.qr; status = 'waiting for link';
      log.info('Open /qr?key=PAGE_KEY on this service to link the spare phone');
      if (PAIR_PHONE && !state.creds.registered && !pairCode) {
        try { pairCode = await sock.requestPairingCode(PAIR_PHONE.replace(/\D/g, '')); log.info({ pairCode }, 'pairing code'); }
        catch (e) { log.error(e, 'pairing code failed'); }
      }
    }
    if (u.connection === 'open') {
      status = 'connected'; lastQr = ''; pairCode = '';
      log.info('WhatsApp connected');
      script('status', { status: 'connected' }).catch(() => {});
      if (GROUP_SET) syncMembers(); else listGroups();
    }
    if (u.connection === 'close') {
      const code = u.lastDisconnect?.error?.output?.statusCode;
      status = 'disconnected (' + code + ')';
      log.warn({ code }, 'connection closed');
      script('status', { status: status }).catch(() => {});
      if (code === DisconnectReason.loggedOut) {
        log.error('Logged out from the phone. Delete the auth folder (redeploy with a fresh volume) and link again.');
        return;
      }
      setTimeout(start, 5000);
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const msg of messages) await onMessage(msg).catch(e => log.error(e, 'message failed'));
  });
}

/* ---------------- small web page for linking / health ---------------- */
http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/qr') {
    if (!PAGE_KEY || url.searchParams.get('key') !== PAGE_KEY) { res.writeHead(403); return res.end('Forbidden'); }
    let body = `<h2>Floor 1 WhatsApp Manager</h2><p>Status: <b>${status}</b></p>`;
    if (pairCode) body += `<p>Or on the spare phone: Linked devices &gt; Link with phone number, enter code: <b style="font-size:28px">${pairCode}</b></p>`;
    if (lastQr) body += `<p>On the spare phone: WhatsApp &gt; Settings &gt; Linked devices &gt; Link a device, then scan:</p><img src="${await QRCode.toDataURL(lastQr, { width: 320 })}">`;
    body += '<p><small>Page refreshes every 15 s.</small></p>';
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return res.end(`<!doctype html><meta http-equiv="refresh" content="15"><body style="font-family:sans-serif;padding:24px">${body}</body>`);
  }
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end('Floor 1 WhatsApp Manager: ' + status);
}).listen(PORT, () => log.info('web on ' + PORT));

if (!SCRIPT_URL || !SCRIPT_KEY) { log.error('Set SCRIPT_URL and SCRIPT_KEY'); }
// A restart: the sheet takes a fresh silent snapshot of the tracker (no posts for jobs already there) and
// drops any Outbox row older than 10 minutes. A failed send is reported once and never retried.
script('status', { status: 'started' }).catch(e => log.error({ err: e.message }, 'could not report restart'));
start();
setInterval(() => sendOutbox().catch(e => log.error(e, 'outbox')), OUTBOX_EVERY_MS);
setInterval(() => syncMembers(), 60 * 60 * 1000);   // hourly: who is in the group (phone + hidden @lid ids)
