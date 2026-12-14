# Floor 1 WhatsApp Manager

> **Dec 14, 2026 (Adrian): NO WHATSAPP.** The Railway service is shut down on purpose and HQ Config `WHATSAPP_POSTING` = OFF. Run `setup()` once after installing this Code.gs: it removes the 1-minute `trackerTick` trigger (posts, GC Reports, board fill) and installs only `jobSuggestionsTick` (every 5 min: HQ "Job Suggestions Queue" → the real tracker's "Job Suggestions") and `checkFullTurnsBot` (every 30 min: reads the real tracker's "Bot Status" B2/B3 and emails Script Property `ALERT_TO` (one or more addresses, comma-separated) once per change: stopped / problem / ok). After installing, run `testFullTurnsAlert` once by hand to prove the email arrives. The Full Turns bot adds Sure yes rows to Work Orders automatically (Needs Assignment); Sure no rows wait in Job Suggestions until a person sets yes; an email row without its Gmail link is forced to Sure no. Floor 1 never suggests a worker. The WhatsApp sections below describe code that is still in the file but no longer scheduled.

Links a spare WhatsApp account (like WhatsApp Web) to the Floor 1 HQ sheet. Built to "FLOOR 1 ↔ FULL TURNS BOT: FULL INSTRUCTIONS" (Dec 11, 2026, with the Dec 11 update: Waiting steps, Finished tab, GC Reports, Job Suggestions). If that document and this code disagree, the document wins; tell Adrian.

- Reads the tracker's Work Orders and Finished tabs every minute and posts fixed-template job notices in ONE group.
- When a worker says done / started / a problem (without tagging the bot), appends ONE row to the tracker's "GC Reports" tab (columns A to I) so the Full Turns bot can ask an admin. 
- Every incoming message is logged to the **WhatsApp Inbox** tab. Photos/files go to the Drive folder **WhatsApp Uploads**.
- Copies checked job suggestions from HQ "Job Suggestions Queue" (any source: client email, Office chat, Square invoice with no work order) to the "Job Suggestions" tab (columns A to I) of **SUGGEST_TRACKER_ID** (the real tracker, Dec 12). Everything else (tracker reads, posts, GC Reports, board fill) uses **TRACKER_ID** (the test copy). GC Reports and Job Suggestions appends are the only writes to a tracker; in the real tracker Floor 1 only appends to Job Suggestions and reads Work Orders + Finished.
- Never a DM, never another group, never clients or property managers.

## Board fill (Floor 1 HQ "Work Orders" only, never the tracker)
Fills EMPTY boxes on the Floor 1 Boards; never overwrites what a person typed. A job is matched only when exactly one open HQ row fits (WO # like 4985-1 = WO-4985-1, else house number + street word + unit).
- **Assigned Workers** ← the tracker's Assigned Worker, once the row looks the same on two reads.
- **Date Started** ← a worker says "started" / "on site" in the group, or the tracker shows In Progress. Status Needs Scheduling / Scheduled → Active in the same step.
- **Done?** ← a worker says "done", or the tracker shows Completed/Invoiced/Paid: writes HQ column W `Suggestion` = `DONE|date|why`. David clicks **Confirm done** on the board (Status Completed + Date Finished) or **Not yet** (`NO|date`, no new Done? that day).
- **Photos / videos** sent in the Floor 1 group (GROUP_ID only; private chats and other groups are never used) by anyone in that group (admins, workers and any other member, since Dec 13): moved from WhatsApp Uploads into the job's Drive Folder; Docs Status Missing → Partial. Only open HQ jobs are matched (not Completed / Invoiced / Past Finished / Cancelled). The job comes from the caption (WO # or "2501 Woodland"), or, with no caption, the last job that sender named in the past 30 minutes if it is still open (and, for a worker in Workers, they are in its Assigned Workers) (Inbox note: "by last named job"). Photos sent before the caption wait 10 minutes for it. Photos or videos sent as a file (document) count too. Up to 20 MB a file (bigger: Inbox note asks the sender to upload to Drive). Unmatched photos stay in WhatsApp Uploads (WhatsApp Inbox note says why).
- **Switch:** HQ Config `BOARD_FILL` = OFF / DRY_RUN / ON (missing = DRY_RUN). DRY_RUN writes only "Would ..." Audit Log rows and moves no photo. Stays DRY_RUN until Adrian approves.
- **Copies no message text:** only worker names from the tracker, dates, fixed words and the photo files themselves. Captions are used only to pick the job.
- Tests: `test/boardfill.test.mjs` (13 cases).

## Settings (Apps Script → Project Settings → Script Properties)
| Property | Value |
|---|---|
| `TRACKER_ID` | the TRACKER TEST COPY for testing; the real tracker only at go-live |
| `SUGGEST_TRACKER_ID` | the REAL tracker `1JRS7ol5chi1uywz4g7IIvu-0yHuV7fzFXoeJ-eNr6s8` (Dec 12): Job Suggestions only. Empty = suggestions go to TRACKER_ID |
| `GROUP_ID` | the one group (…@g.us). Railway variable `GROUP_ID` must be the same |
| `ADMINS` | `Adrian:digits, Venn:digits, David:digits` |
| `SCRIPT_KEY` | same as Railway `SCRIPT_KEY` |
| `UPLOAD_FOLDER_ID` | Drive folder for uploads |
| `ALERT_TO` | (Dec 14) the address `checkFullTurnsBot` emails when the Full Turns bot stops or reports a problem |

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
| Job Suggestions go to SUGGEST_TRACKER_ID only (append Job Suggestions; read Work Orders + Finished, any other tab throws); duplicates matched as street words (N = North, St = Street, Ave = Avenue, case and punctuation ignored) + unit + trade; a "?" in address / unit / trade or an unclear trade = Sure no; From may be a first name, "Office chat" or "Square #NNNNNN" | `trackerBook('suggest')`, `suggestTick()`, tests "Two trackers", "Duplicates", "Sure" |
| Waiting rows: no post until Waiting → Assigned; key for "-" rows includes Trade; a job moving to Finished is the same job | `trackerJobs()`, `targetTold()`, `buildPosts()` |
| Fixed templates only: new job, reassigned, unassigned, 2nd worker joins, one worker off, cancelled, done | `buildPosts()` |
| Two reads must agree before acting; no change = no post | `trackerTick()` |
| Final filter (codes, keys, passwords, phones, emails, money, 4–6 digit numbers, non-Drive links) | `unsafeReasons()` in Code.gs and identical `safety.js` before sending |
| One group only; the bot answers only there, only when tagged or replied to | `incoming()`, `index.js` |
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
`npm test` runs 70 tests (Dec 14): the spec cases, anti-spam, board fill, two trackers, and 5 Dec 14 tests (setup() triggers, suggestions without WhatsApp, email link → Sure no, checkFullTurnsBot alerts, testFullTurnsAlert). Last run: `test/LAST_RUN.txt`.
