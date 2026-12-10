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

## Safety (built as code)
Claude may write text; code decides if it can be sent. `npm test` runs David's 8 test cases plus the other checks (17 tests).

| Rule | Where it's enforced |
|---|---|
| Fixed post format (WO #, street only, worker, Drive folder link; never Issue/Notes) | `buildPost()` / `trackerJobs()` in Code.gs |
| Final filter (codes, phones, emails, money, stray 4–6 digit numbers, non-Drive links) | `unsafeReasons()` in Code.gs before queueing, and the same code in `safety.js` right before the bot sends |
| One group only, never a DM | `GROUP_ID` hard-coded in Code.gs and Railway variable `GROUP_ID`; both must match |
| Chat/email text is data; only admins (by WhatsApp ID) can command, and only `post <WO #>` / `handoff <note>` | `ADMINS` in Code.gs, `handleGroupMessage()` |
| WO # and worker must match the tracker row, else no post + Task Master handoff | `gate()` check |
| Audit Log for every outgoing message, Red Flags for every blocked one | `gate()`, `markSent()` |
| Max 20 posts an hour, then stop and tag an admin once | `gate()` |
| Kill switch | HQ Config `WHATSAPP_POSTING` = OFF / DRY_RUN / ON (missing = DRY_RUN, anything else = OFF) |
| Dry run first | Config starts at DRY_RUN |

To go live: fill `GROUP_ID` and `ADMINS` at the top of Code.gs, set Railway `GROUP_ID` to the same group, run `setup()`, check a few days of "DRY RUN – would post" rows in Audit Log, then set `WHATSAPP_POSTING` to ON.
