# Board fill: review package for Adrian (Dec 11, 2026)

Requested by David. **Not live.** HQ Config `BOARD_FILL` is missing, which means DRY_RUN: it only writes "Would ..." rows in the HQ Audit Log. Please review it with Claude Code. Only Adrian's Claude Code deploys. Nothing here goes to Railway (the Railway bot, index.js, is unchanged).

Commits on `review-for-local`: `09b7a07` (board fill), plus the follow-up commit that adds the DRY_RUN switch, limits photos to the group, and this file (the commit id is in the review message).

## What it fills in
It writes to one sheet only: **"00 Floor 1 HQ"** (`1LrDMPeFNaXe7nHtgZjwxiE0jsHE_gxLsG0GpMmuRpA8`), tab **Work Orders**. It fills **empty** boxes only and never overwrites what a person typed.

| HQ Work Orders column | Filled with | Where it comes from |
|---|---|---|
| J Assigned Workers | the worker's name | tracker Work Orders / Finished column H (read only), after two reads agree |
| H Date Started (text `yyyy-MM-dd`) | today | a worker writes "started" / "on site" in the Floor 1 group, or tracker column J says In Progress |
| K Status | Active (only from Needs Scheduling / Scheduled, and only in the same step that fills Date Started) | same as above |
| W Suggestion (new column) | `DONE|date|<worker> said done in WhatsApp` or `DONE|date|Tracker shows Completed` | a worker writes "done" in the group, or tracker status Completed / Invoiced / Paid. David confirms on the Floor 1 Boards. Nothing is marked done automatically. |
| L Docs Status | Partial (only from Missing / empty) | after photos are filed |
| U Last Updated, V Updated By | time, "WhatsApp Manager" | each write |

**Photos:** photos and videos that **anyone** sends **in the Floor 1 group (GROUP_ID)** (admins, workers, and since Dec 13 any other group member) are moved from the Drive folder "WhatsApp Uploads" into the job's Drive Folder (HQ column P). The caption (WO # or house number + street, e.g. "2501 Woodland") picks the job. **Only open HQ rows are matched**: rows with Status Completed, Invoiced, Past Finished or Cancelled are skipped, so a repeat address never reaches an old job's folder. A photo with no caption uses the last job that person named in the group in the past 30 minutes, but only if that job is still open and, for a worker, their name is in its Assigned Workers (column J). The WhatsApp Inbox note then says "filed in <WO> by last named job" so a misfile is easy to spot. A job is used only when exactly one open HQ row fits. Otherwise the photo stays in WhatsApp Uploads.

**WhatsApp source:** only messages in the one Floor 1 group (Script Property `GROUP_ID`, which must equal Railway `GROUP_ID`). Private chats and other groups are never used for board fill. They are still only logged in WhatsApp Inbox, the same as before.

The board's own invoice fill (Invoice #, Invoice Status, Amount from the HQ Invoices tab) is page code in the Floor 1 Boards, not this script.

## Rules it keeps (checked by tests)
- **The tracker is never written** apart from the existing door: one 9-cell row appended to GC Reports or Job Suggestions. Board fill doesn't use that door. It only reads the tracker's Work Orders, Finished and Workers tabs. Test: "The tracker is read only…" (static check plus a write trap on every tracker tab in every test) and `trackerWrites` is empty in the board tests.
- **Floor 1 group only:** Board 7 checks that photos and text sent privately to the bot (even by David) do nothing (strangers included). Board 13 checks that any group member's photos and videos are filed.
- **No codes, phone numbers or prices are copied:** board fill never copies message text. It writes only worker names (from the tracker), dates, fixed words and the photo files. Board 10 sends "lockbox 4521, 443-555-0199, $350 / $1,300" in a caption and a message, and checks that none of it appears in HQ Work Orders or the Audit Log.
- **Switch:** HQ Config `BOARD_FILL` = OFF / DRY_RUN / ON (missing = DRY_RUN, anything else = OFF). Board 9 checks that DRY_RUN changes nothing in HQ Work Orders (not even the W header) and moves no photo, and that OFF writes nothing at all.

## Adrian's review of b903a0b (fixed in the next commit)
1. Photo and text matching skip Completed, Invoiced, Past Finished and Cancelled rows (`hqOpenRows()`). Test: Board 11.
2. Uncaptioned photos use the remembered job only if it's still open and, for a worker, they are in column J (`recalledJob()`). Otherwise the photo stays in WhatsApp Uploads. Test: Board 12. For an admin (Adrian, Venn, David), who is never in column J, the job only has to be open.
3. The WhatsApp Inbox note and the Audit Log row say "by last named job, no job in the caption" when a photo was filed by memory. Test: Board 12.

Photos sent before a caption (an album) still wait up to 10 minutes and are filed by the caption that follows. That is caption-based, not memory-based.

## Tests (`npm test`, full log in `test/LAST_RUN.txt`)
56 of 56 pass: the 44 existing safety and spec tests plus 12 board-fill tests:
1. Tracker assigns Luis → Assigned Workers = Luis after two reads; an existing name is never overwritten.
2. Tracker In Progress → Date Started today, Status Active; an existing Date Started stays.
3. Worker "started" / "done" → Date Started; Done? suggestion only (Status unchanged).
4. Tracker Completed → one Done?; none if HQ is already Completed; "Not yet" blocks it for the day.
5. Captioned photo in the group → job's Drive folder, Docs Partial; following photos go to the same job.
6. Album: photos sent before the caption wait 10 minutes and go with it; a message naming the WO # works too.
7. Private chats (anyone) and two possible jobs (4409 Moravia, two units) → not filed until the unit is given.
8. A worker's photo in the group → filed.
9. DRY_RUN / OFF switch.
10. No codes, phones or prices copied.
11. Repeat address: Active job gets the photo, Invoiced job never does; Invoiced / Completed / Past Finished / Cancelled only → not filed.
12. Uncaptioned photo: not filed for a worker who isn't in Assigned Workers, filed (with "by last named job") once they are, not filed once the job is Completed.

## To turn it on (after approval)
1. Install Code.gs from the approved commit into the HQ Apps Script.
2. In HQ Config, add `BOARD_FILL` = `DRY_RUN`, then read the "Would ..." Audit Log rows for a day.
3. Set `BOARD_FILL` = `ON`.
13. Anyone in the Floor 1 group (not an admin, not in Workers): captioned photo, captioned video, uncaptioned video after naming a job, and a photo sent as a file → filed; a PDF and a private-chat photo → not filed.
