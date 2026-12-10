# Floor 1 WhatsApp Manager

Links a spare WhatsApp account (like WhatsApp Web) to the Floor 1 HQ sheet.

- Every incoming message is logged to the **WhatsApp Inbox** tab (the hourly Floor 1 check handles it).
- Instant rule-based replies: `help`, `today`, `tomorrow`, `status <WO# or address>`, `tasks` (owner), and "Got it ✅" confirmations.
- Photos/videos/files are saved to the Drive folder **WhatsApp Uploads**.
- Sends only **WhatsApp Outbox** rows marked `Approved` (checked every minute, sent slowly).
- To create a group: an approved Outbox row with To = `newgroup: <Group name>: 15551234567, 15557654321` and the first message as Text.

## Railway
1. New project → Deploy from GitHub repo → this repo.
2. Add a **Volume** to the service, mount path `/data` (keeps the WhatsApp login).
3. Variables: `SCRIPT_URL`, `SCRIPT_KEY`, `PAGE_KEY` (and optional `PAIR_PHONE`).
4. Settings → Networking → Generate Domain. Open `https://<domain>/qr?key=<PAGE_KEY>` and scan with the spare phone
   (WhatsApp → Settings → Linked devices → Link a device).

`apps-script/Code.gs` is the sheet side (Extensions → Apps Script in the HQ sheet, deploy as Web app).

Unofficial WhatsApp client (Baileys): WhatsApp may ban the number. Keep volume low and avoid messaging strangers.
