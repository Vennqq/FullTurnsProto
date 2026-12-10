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

## Rule 3 (from David): group only, tracker only
- Floor 1 posts ONLY in its own WhatsApp group (named "Floor 1"; set GROUP_NAME to change). It never messages anyone one-on-one; the bot refuses one-on-one sends.
- Posts come only from the Full Turns tracker (read only): new "Bot Log" rows + that job's "Work Orders" row. `trackerTick` runs every minute (setup() installs it).
- Templates: Assigned "@<worker> new job WO ___: <address>, <issue>. Photos: <link>." / Reassigned "@<old> you're off WO ___, don't go. @<new> it's yours: ..." / Cancelled "@<worker> WO ___ is CANCELLED, don't go." / Done "WO ___ done ✅ (<worker>)."
- Own record in HQ tab "WhatsApp Posted" (WO #, worker, state) so nothing posts twice. The first run only remembers current jobs; it posts nothing.
- Workers are tagged by their name in the tracker's Workers tab (a real @mention if the tab has their number). Missing or matching two people: the admin (ADMIN_PHONE / OWNER_PHONE) is tagged instead.
- Codes, client phones, prices and payment amounts are removed before posting ("ask an admin for the code").
- If someone in the group says done / can't go / asks for a change: nothing changes; the admin is tagged and a Handoff goes to Task Master.
- One message per update, 4–8 seconds apart, at most 5 a minute.
