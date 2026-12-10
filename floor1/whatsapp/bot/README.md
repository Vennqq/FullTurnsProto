# Floor 1 WhatsApp Manager

Links a spare WhatsApp account (like WhatsApp Web) to the Floor 1 HQ sheet. Built to "FLOOR 1 ↔ FULL TURNS BOT: FULL INSTRUCTIONS" (Dec 11, 2026). If that document and this code disagree, the document wins; tell Adrian.

- Reads the Full Turns bot's tracker every minute (read only) and posts fixed-template job notices in ONE group.
- Every incoming message is logged to the **WhatsApp Inbox** tab. Photos/files go to the Drive folder **WhatsApp Uploads**.
- Never a DM, never another group, never clients or property managers.

## Settings (Apps Script → Project Settings → Script Properties)
| Property | Value |
|---|---|
| `TRACKER_ID` | the TRACKER TEST COPY for testing; the real tracker only at go-live |
| `GROUP_ID` | the one group (…@g.us). Railway variable `GROUP_ID` must be the same |
| `ADMINS` | `Adrian:digits, Venn:digits, David:digits` |
| `SCRIPT_KEY` | same as Railway `SCRIPT_KEY` |
| `UPLOAD_FOLDER_ID` | Drive folder for uploads |

HQ Config `WHATSAPP_POSTING` = OFF / DRY_RUN / ON (missing = DRY_RUN, anything else = OFF). `SAFE_PHRASES` is edited by admins only.
Run `setup()` once: it logs the tracker title, group, admins, mode and every tracker ID ever opened, then installs the 1-minute `trackerTick`.

## Railway
1. Deploy from this repo, add a Volume at `/data`.
2. Variables: `SCRIPT_URL`, `SCRIPT_KEY`, `PAGE_KEY`, `GROUP_ID`.
3. Open `https://<domain>/qr?key=<PAGE_KEY>` and link the spare phone.

Unofficial WhatsApp client (Baileys): WhatsApp may ban the number. Keep volume low.

## Safety (built as code)
| Rule | Where |
|---|---|
| Tracker is read only (one door: `readTrackerTab`, read calls only, no hard-coded ID) | Code.gs, static test |
| Fixed templates only: new job, reassigned, unassigned, cancelled, done | `buildPost()` |
| Two reads must agree before acting; no change = no post | `trackerTick()` |
| Final filter (codes, keys, passwords, phones, emails, money, 4–6 digit numbers, non-Drive links) | `unsafeReasons()` in Code.gs and identical `safety.js` before sending |
| One group only; the bot answers only there, only when tagged or replied to | `incoming()`, `index.js` |
| Only admins (by phone or LID) can command: `post <WO #>`, `handoff <note>`, `whoami` | `groupMessage()` |
| Worker must be one exact active match in Workers, else admin tagged, no guess | `tagsFor()` |
| Audit Log for each post / dry run, Red Flag for each block | `gate()`, `markSent()` |
| Max 20 posts an hour, one admin alert; one admin tag per WO per hour | `gate()`, `adminTag()` |
| Changes needed in the tracker → Handoff to an admin | `act()` |

## Tests
`npm test` runs the spec's 16 cases plus 9 extra checks against a fake TEST COPY (25 tests). Last run: `test/LAST_RUN.txt`.
