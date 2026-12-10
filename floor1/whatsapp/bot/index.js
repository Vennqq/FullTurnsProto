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

import makeWASocket, {
  useMultiFileAuthState, DisconnectReason, downloadMediaMessage,
  fetchLatestBaileysVersion, Browsers, isJidGroup,
} from 'baileys';
import http from 'node:http';
import QRCode from 'qrcode';
import pino from 'pino';

const {
  SCRIPT_URL, SCRIPT_KEY, PAGE_KEY = '', PAIR_PHONE = '',
  AUTH_DIR = '/data/auth', PORT = 8080,
} = process.env;
const log = pino({ level: 'info' });
const MAX_MEDIA = 8 * 1024 * 1024;           // 8 MB per file sent to Drive
const OUTBOX_EVERY_MS = 60 * 1000;           // check approved messages every minute
const sleep = ms => new Promise(r => setTimeout(r, ms));
const toJids = list => (list || []).map(n => String(n).replace(/\D/g, '')).filter(Boolean).map(n => n + '@s.whatsapp.net');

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

/* ---------------- incoming ---------------- */
async function onMessage(msg) {
  if (!msg.message || msg.key.fromMe) return;
  const chat = msg.key.remoteJid;
  if (!chat || chat === 'status@broadcast' || chat.endsWith('@newsletter')) return;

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
    fromJid: sender,
    name: msg.pushName || '',
    type: d.type,
    text: d.text,
    mime: d.mime || '',
    fileName: d.fileName || '',
    time: Number(msg.messageTimestamp) * 1000 || Date.now(),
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

  // Rule 3: only ever answer inside a group (Floor 1's own group), never one-on-one.
  if (ans && ans.reply && isJidGroup(chat)) {
    await sock.sendPresenceUpdate('composing', chat).catch(() => {});
    await sleep(1200 + Math.random() * 1500);
    await sock.sendMessage(chat, { text: ans.reply, mentions: toJids(ans.mentions) }, { quoted: msg }).catch(e => log.error(e, 'reply failed'));
  }
}

/* ---------------- approved outbox ---------------- */
async function sendOutbox() {
  if (status !== 'connected') return;
  let rows;
  try { rows = (await script('outbox')).rows || []; } catch (e) { log.error({ err: e.message }, 'outbox read failed'); return; }
  for (const r of rows) {
    const result = { row: r.row, ok: false, id: '', error: '' };
    try {
      const to = String(r.to || '').trim();
      if (/^newgroup:/i.test(to)) {
        // To = "newgroup: <Group name>: 15551234567, 15557654321"
        const [, name, list] = to.match(/^newgroup:\s*([^:]+):\s*(.+)$/i) || [];
        if (!name || !list) throw new Error('Use: newgroup: <name>: <number>, <number>');
        const people = list.split(/[,\s]+/).filter(Boolean).map(n => n.replace(/\D/g, '') + '@s.whatsapp.net');
        const g = await sock.groupCreate(name.trim(), people);
        if (r.text) await sock.sendMessage(g.id, { text: r.text });
        result.ok = true; result.id = g.id;
      } else {
        if (!to.endsWith('@g.us')) throw new Error('One-on-one messages are turned off (group only)');
        const sent = await sock.sendMessage(to, { text: r.text, mentions: toJids(r.mentions) });
        result.ok = true; result.id = sent?.key?.id || '';
      }
    } catch (e) { result.error = e.message; }
    await script('sent', result).catch(e => log.error({ err: e.message }, 'could not mark sent'));
    await sleep(4000 + Math.random() * 4000);   // one message per update, a few seconds apart
  }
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
      script('status', { status: 'connected', me: phoneOf(sock.user?.id) }).catch(() => {});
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
start();
setInterval(() => sendOutbox().catch(e => log.error(e, 'outbox')), OUTBOX_EVERY_MS);
