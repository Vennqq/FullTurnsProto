# Floor 1 WhatsApp Manager

Links a spare WhatsApp account (like WhatsApp Web) to the Floor 1 HQ sheet. Built to "FLOOR 1 ↔ FULL TURNS BOT: FULL INSTRUCTIONS" (Dec 11, 2026, with the Dec 11 update: Waiting steps, Finished tab, GC Reports, Job Suggestions). If that document and this code disagree, the document wins; tell Adrian.

- Reads the tracker's Work Orders and Finished tabs every minute and posts fixed-template job notices in ONE group.
- When a worker says done / started / a problem (without tagging the bot), appends ONE row to the tracker's "GC Reports" tab (columns A to I) so the Full Turns bot can ask an admin. 
- Every incoming message is logged to the **WhatsApp Inbox** tab. Photos/files go to the Drive folder **WhatsApp Uploads**.
- Copies the Email Manager's checked job suggestions from HQ "Job Suggestions Queue" to the tracker's "Job Suggestions" tab (columns A to I). GC Reports and Job Suggestions appends are the only writes to the tracker.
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
| Tracker is read only (one door `trackerBook`: `readTrackerTab` reads; `appendTrackerRow` appends 9 cells to GC Reports or Job Suggestions only and throws for any other tab; no hard-coded ID) | Code.gs, static test, write trap in the test harness |
| Job Suggestions: AppFolio skipped, street address required, one address per row, no duplicates of open / last-30-days jobs, unsafe scope sentences removed, Gmail links only | `suggestTick()` |
| Waiting rows: no post until Waiting → Assigned; key for "-" rows includes Trade; a job moving to Finished is the same job | `trackerJobs()`, `targetTold()`, `buildPosts()` |
| Fixed templates only: new job, reassigned, unassigned, 2nd worker joins, one worker off, cancelled, done | `buildPosts()` |
| Two reads must agree before acting; no change = no post | `trackerTick()` |
| Final filter (codes, keys, passwords, phones, emails, money, 4–6 digit numbers, non-Drive links) | `unsafeReasons()` in Code.gs and identical `safety.js` before sending |
| One group only: `index.js` drops every other chat (DMs, other groups) before anything reaches the sheet (no Inbox row, no media); without GROUP_ID it only logs group ids + names. The bot answers only there, only when tagged or replied to | `onMessage()` in `index.js`, `incoming()` |
| Only admins (by phone or LID) can command: `post <WO #>`, `handoff <note>`, `whoami` | `groupMessage()` |
| Worker must be one exact active match in Workers, else admin tagged, no guess | `tagsFor()` |
| Audit Log for each post / dry run, Red Flag for each block | `gate()`, `markSent()` |
| Max 20 posts an hour, one admin alert; one admin tag per WO per hour | `gate()`, `adminTag()` |
| No floods: first run and every restart (bot restart, `setup()`, new TRACKER_ID, no run for 15+ min) = silent snapshot, 0 posts | `snapshotReason()`, `trackerTick()` |
| No catch-up: a new group member or a new number in Workers column C never triggers old posts | `trackerTick()` (posts only on tracker changes) |
| A failed send is logged and dropped; an Outbox row not sent within 10 minutes is dropped, never sent late | `markSent()`, `outbox()` |
| More than 5 posts in one run = none sent, High Red Flag, HQ Config `WHATSAPP_HOLD` set; nothing posts until an admin clears that cell | `flushRun()`, `gate()` |
| Changes needed in the tracker → Handoff to an admin | `act()` |

## Tests
`npm test` runs the spec's 27 cases, the 4 anti-spam cases (plus a dropped-send check) and 9 extra checks against a fake TEST COPY (42 tests, incl. a job with no address yet). Last run: `test/LAST_RUN.txt`.
