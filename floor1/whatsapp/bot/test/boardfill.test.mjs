// Board fill: what the WhatsApp Manager copies onto Floor 1 HQ "Work Orders" (the Floor 1 Boards). Run: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, hqRow, HQC, ADMINS } from './harness.mjs';

const pad = n => String(n).padStart(2, '0');
const d = new Date(), TODAY = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const LUIS = '90000000000101@lid', DAVID = ADMINS.David, STRANGER = '14105559999';
const F = id => 'https://drive.google.com/drive/folders/' + id;
const HQ_JOBS = () => [
  hqRow({ wo: 'WO-4985-1', client: 'Better MGMT, LLC', address: '1808 Walbrook Ave', status: 'Scheduled', docs: 'Missing', folder: F('FolderWalbrook01') }),
  hqRow({ wo: 'F1-261209-03', client: 'The Mount Washington Group', address: '2501 Woodland Ave', unit: 'Unit C3', status: 'Scheduled', docs: 'Missing', folder: F('FolderWoodland01') }),
  hqRow({ wo: 'F1-261209-04', client: 'Moravia Park Apartments', address: '4409 Moravia Rd, Baltimore, MD 21206', unit: 'Unit 11', status: 'Needs Scheduling', docs: 'Missing', folder: F('FolderMoravia11') }),
  hqRow({ wo: 'F1-261209-05', client: 'Moravia Park Apartments', address: '4409 Moravia Rd, Baltimore, MD 21206', unit: 'Unit 8', status: 'Needs Scheduling', docs: 'Missing', folder: F('FolderMoravia08') }),
  hqRow({ wo: 'F1-261209-09', client: 'The Mount Washington Group', address: '8871 Fontana', status: 'Scheduled', workers: 'Bryan', docs: 'Missing', folder: F('FolderFontana01') }),
];
function env(board = 'ON', jobs = HQ_JOBS()) { const e = makeEnv({ hqWorkOrders: jobs }); if (board) e.setConfig('BOARD_FILL', board); assert.equal(e.tick(), 'seeded'); return e; }
const row = (e, wo) => e.hqWO().find(r => r[0] === wo);
const photo = (e, sendFn, from, caption = '') => sendFn(from, caption, { type: 'image', media: 'AAAA', mime: 'image/jpeg' });

test('Board 1. Tracker assigns Luis to 4985-1 → HQ WO-4985-1 Assigned Workers = Luis (two reads first); a name already there is never overwritten', () => {
  const e = env();
  e.addRow({ wo: '4985-1', client: 'Better MGMT', address: '1808 Walbrook Ave, Baltimore MD 21217', worker: 'Luis', status: 'Assigned' });
  e.tick();
  assert.equal(row(e, 'WO-4985-1')[HQC.workers], '', 'not after one read');
  e.tick();
  assert.equal(row(e, 'WO-4985-1')[HQC.workers], 'Luis');
  assert.equal(row(e, 'WO-4985-1')[HQC.by], 'WhatsApp Manager');
  assert.ok(e.audit().some(a => a[3] === 'WO-4985-1' && a[4] === 'Assigned Workers' && a[6] === 'Luis'));
  // Fontana already says Bryan on the board: the tracker's Luis does not replace it
  e.addRow({ wo: '-', client: 'Mount Washington', address: '8871 Fontana', trade: 'Cleaning', worker: 'Luis', status: 'Assigned' });
  e.settle(); e.tick();
  assert.equal(row(e, 'F1-261209-09')[HQC.workers], 'Bryan');
  assert.deepEqual(e.trackerWrites, []);
});

test('Board 2. Tracker In Progress → Date Started today, Status Scheduled → Active; an existing Date Started stays', () => {
  const e = env();
  const i = e.addRow({ wo: '4985-1', client: 'Better MGMT', address: '1808 Walbrook Ave', worker: 'Luis', status: 'Assigned' });
  e.settle();
  e.edit(i, { status: 'In Progress' }); e.settle();
  assert.equal(row(e, 'WO-4985-1')[HQC.started], TODAY);
  assert.equal(row(e, 'WO-4985-1')[HQC.status], 'Active');
  row(e, 'WO-4985-1')[HQC.started] = '2026-12-01';
  e.tick(); e.tick();
  assert.equal(row(e, 'WO-4985-1')[HQC.started], '2026-12-01');
});

test('Board 3. Worker says "started 1808 Walbrook" → Date Started; "done 1808 Walbrook" → a Done? suggestion only (Status not changed)', () => {
  const e = env();
  e.addRow({ wo: '4985-1', client: 'Better MGMT', address: '1808 Walbrook Ave', worker: 'Luis', status: 'Assigned' });
  e.settle();
  e.say(LUIS, 'started 1808 Walbrook');
  assert.equal(row(e, 'WO-4985-1')[HQC.started], TODAY);
  assert.equal(row(e, 'WO-4985-1')[HQC.status], 'Active');
  e.say(LUIS, 'done 1808 Walbrook');
  assert.equal(row(e, 'WO-4985-1')[HQC.suggest], 'DONE|' + TODAY + '|Luis said done in WhatsApp');
  assert.equal(row(e, 'WO-4985-1')[HQC.status], 'Active', 'David confirms on the board');
  assert.equal(e.hqWO()[0][HQC.suggest], 'Suggestion', 'column W header added');
  assert.deepEqual(e.trackerWrites, []);
});

test('Board 4. Tracker Completed → Done? once; not when the board already says Completed; "Not yet" (NO|today) blocks it for today', () => {
  const e = env();
  const i = e.addRow({ wo: '4985-1', client: 'Better MGMT', address: '1808 Walbrook Ave', worker: 'Luis', status: 'Assigned' });
  e.settle();
  row(e, 'WO-4985-1')[HQC.suggest] = 'NO|' + TODAY;
  e.edit(i, { status: 'Completed', completed: '2026-12-10' }); e.settle(); e.tick();
  assert.equal(row(e, 'WO-4985-1')[HQC.suggest], 'NO|' + TODAY);
  row(e, 'WO-4985-1')[HQC.suggest] = 'NO|2026-01-01';
  e.tick();
  assert.equal(row(e, 'WO-4985-1')[HQC.suggest], 'DONE|2026-12-10|Tracker shows Completed');
  row(e, 'WO-4985-1')[HQC.suggest] = '';
  row(e, 'WO-4985-1')[HQC.status] = 'Completed';
  e.tick();
  assert.equal(row(e, 'WO-4985-1')[HQC.suggest], '');
});

test('Board 5. David sends a photo captioned "2501 Woodland" in the Floor 1 group → in that job\'s Drive folder, Docs Partial; the next photos without a caption follow', () => {
  const e = env();
  photo(e, e.say, DAVID, '2501 Woodland before');
  photo(e, e.say, DAVID);
  photo(e, e.say, DAVID);
  assert.equal(e.inFolder('FolderWoodland01').length, 3);
  assert.equal(row(e, 'F1-261209-03')[HQC.docs], 'Partial');
  assert.match(e.hq.getSheetByName('WhatsApp Inbox').rows.at(-1)[10], /filed in F1-261209-03/);
  assert.equal(e.outboxRows().length, 0, 'photos get no reply');
});

test('Board 6. Album: photos before the caption wait, then go with it; a text naming the WO # also works', () => {
  const e = env();
  photo(e, e.say, DAVID);
  photo(e, e.say, DAVID);
  assert.equal(e.inFolder('FolderWalbrook01').length, 0);
  photo(e, e.say, DAVID, 'WO-4985-1 after');
  assert.equal(e.inFolder('FolderWalbrook01').length, 3);
  e.say(DAVID, 'F1-261209-09');
  photo(e, e.say, DAVID);
  assert.equal(e.inFolder('FolderFontana01').length, 1);
});

test('Board 7. Not filed: anything sent privately to the bot (even by David or a stranger), and "4409 Moravia" (two units) until the unit is given', () => {
  const e = env();
  photo(e, e.dm, DAVID, '2501 Woodland');
  photo(e, e.dm, '14105550101', '2501 Woodland');
  photo(e, e.dm, STRANGER, '2501 Woodland');
  e.dm(DAVID, '2501 Woodland');
  photo(e, e.say, DAVID);
  assert.equal(e.inFolder('FolderWoodland01').length, 0);
  assert.equal(e.inFolder('FolderWoodland01').length, 0, 'a private message names no job either');
  photo(e, e.say, DAVID, '4409 Moravia');
  assert.equal(e.inFolder('FolderMoravia08').length + e.inFolder('FolderMoravia11').length, 0);
  photo(e, e.say, DAVID, '4409 Moravia unit 8');
  assert.equal(e.inFolder('FolderMoravia08').length, 3, 'the photos waiting for a caption go too');
  assert.equal(e.inFolder('FolderMoravia11').length, 0);
});

test('Board 8. A worker in the group sends a photo captioned with their job → filed', () => {
  const e = env();
  photo(e, e.say, LUIS, '1808 walbrook kitchen');
  assert.equal(e.inFolder('FolderWalbrook01').length, 1);
  assert.deepEqual(e.trackerWrites, []);
});

test('Board 9. BOARD_FILL missing = DRY_RUN: nothing written to HQ Work Orders, no photo moved, only "Would ..." Audit Log rows; OFF = nothing at all', () => {
  const e = env(null);
  const before = JSON.stringify(e.hqWO());
  e.addRow({ wo: '4985-1', client: 'Better MGMT', address: '1808 Walbrook Ave', worker: 'Luis', status: 'Assigned' });
  e.settle();
  e.say(LUIS, 'started 1808 Walbrook');
  e.say(LUIS, 'done 1808 Walbrook');
  photo(e, e.say, DAVID, '2501 Woodland');
  assert.equal(JSON.stringify(e.hqWO()), before, 'HQ Work Orders unchanged (not even the W header)');
  assert.equal(e.inFolder('FolderWoodland01').length, 0);
  const would = e.audit().filter(a => /^Would /.test(a[4])).map(a => a[3] + ' ' + a[4] + ' ' + a[6]);
  assert.ok(would.includes('WO-4985-1 Would set Assigned Workers Luis'));
  assert.ok(would.includes('WO-4985-1 Would set Date Started ' + TODAY));
  assert.ok(would.some(w => w.startsWith('WO-4985-1 Would set Suggestion DONE|')));
  assert.ok(would.includes('F1-261209-03 Would move photos 1'));
  const off = env('OFF');
  photo(off, off.say, DAVID, '2501 Woodland');
  off.say(LUIS, 'started 1808 Walbrook');
  assert.equal(off.audit().filter(a => /^Would /.test(a[4])).length, 0);
  assert.equal(off.inFolder('FolderWoodland01').length, 0);
  assert.deepEqual(e.trackerWrites, []);
});

test('Board 10. Nothing a person typed is copied: a caption or message with a code, phone number or price never reaches HQ Work Orders or the Audit Log', () => {
  const e = env();
  e.addRow({ wo: '4985-1', client: 'Better MGMT', address: '1808 Walbrook Ave', worker: 'Luis', status: 'Assigned' });
  e.settle();
  photo(e, e.say, DAVID, '2501 Woodland lockbox 4521 call 443-555-0199 $350');
  e.say(LUIS, 'done 1808 Walbrook code 4521 tenant 443-555-0199 $1,300');
  const hqText = JSON.stringify(e.hqWO()) + JSON.stringify(e.audit());
  for (const bad of ['4521', '443-555-0199', '$350', '1,300', 'lockbox', 'tenant']) assert.ok(!hqText.includes(bad), bad);
  assert.equal(e.inFolder('FolderWoodland01').length, 1);
});

const inboxNote = e => e.hq.getSheetByName('WhatsApp Inbox').rows.at(-1)[10];
test('Board 11. Repeat address: photo of "1808 Walbrook" goes to the Active job, never the old Invoiced one; Invoiced only → not filed', () => {
  const OLD = hqRow({ wo: 'WO-4000-1', client: 'Better MGMT, LLC', address: '1808 Walbrook Ave', status: 'Invoiced', docs: 'Complete', folder: F('FolderWalbrookOld') });
  const NEW = hqRow({ wo: 'WO-4985-1', client: 'Better MGMT, LLC', address: '1808 Walbrook Ave', status: 'Active', docs: 'Missing', folder: F('FolderWalbrook01') });
  const e = env('ON', [OLD, NEW]);
  photo(e, e.say, DAVID, '1808 Walbrook kitchen');
  assert.equal(e.inFolder('FolderWalbrook01').length, 1);
  assert.equal(e.inFolder('FolderWalbrookOld').length, 0);
  e.say(DAVID, 'WO-4000-1');                                   // naming a closed job by WO # does not set the memory either
  photo(e, e.say, DAVID);
  assert.equal(e.inFolder('FolderWalbrookOld').length, 0);
  const only = env('ON', [OLD]);
  photo(only, only.say, DAVID, '1808 Walbrook');
  photo(only, only.say, DAVID, 'WO-4000-1');
  assert.equal(only.inFolder('FolderWalbrookOld').length, 0);
  assert.match(inboxNote(only), /not filed yet/);
  for (const st of ['Completed', 'Past Finished', 'Cancelled']) {
    const c = env('ON', [hqRow({ wo: 'WO-4000-1', address: '1808 Walbrook Ave', status: st, folder: F('FolderWalbrookOld') })]);
    photo(c, c.say, DAVID, '1808 Walbrook');
    assert.equal(c.inFolder('FolderWalbrookOld').length, 0, st);
  }
});

test('Board 12. Uncaptioned photo uses the remembered job only if it is still open and the worker is in its Assigned Workers; the Inbox note says "by last named job"', () => {
  const e = env();
  e.say(LUIS, '1808 Walbrook');                                // Luis is not in WO-4985-1's Assigned Workers (J empty)
  photo(e, e.say, LUIS);
  assert.equal(e.inFolder('FolderWalbrook01').length, 0);
  assert.match(inboxNote(e), /not filed yet/);
  row(e, 'WO-4985-1')[HQC.workers] = 'Bryan & Luis';
  photo(e, e.say, LUIS);
  assert.equal(e.inFolder('FolderWalbrook01').length, 1);
  assert.match(inboxNote(e), /filed in WO-4985-1 by last named job/);
  assert.ok(e.audit().some(a => a[3] === 'WO-4985-1' && a[4] === 'Photos added' && /last named job/.test(a[7])));
  photo(e, e.say, LUIS, '1808 Walbrook bathroom');             // a caption files it, plus the earlier photo waiting for a caption (album)
  assert.doesNotMatch(inboxNote(e), /last named job/);
  assert.equal(e.inFolder('FolderWalbrook01').length, 3);
  row(e, 'WO-4985-1')[HQC.status] = 'Completed';               // job closed since it was named → stays in WhatsApp Uploads
  photo(e, e.say, LUIS);
  assert.equal(e.inFolder('FolderWalbrook01').length, 3);
  assert.match(inboxNote(e), /not filed yet/);
});

test('Board 13. Anyone in the Floor 1 group (not an admin, not in Workers) can send photos and videos: filed by caption or by the job they just named; still never from a private chat', () => {
  const e = env();
  photo(e, e.say, STRANGER, '2501 Woodland');
  assert.equal(e.inFolder('FolderWoodland01').length, 1, 'a group member\'s captioned photo is filed');
  e.say(STRANGER, '2501 Woodland back room', { type: 'video', media: 'AAAA', mime: 'video/mp4' });
  assert.equal(e.inFolder('FolderWoodland01').length, 2, 'a video is filed the same way');
  e.say(STRANGER, '', { type: 'video', media: 'AAAA', mime: 'video/mp4' });
  assert.equal(e.inFolder('FolderWoodland01').length, 3, 'no caption: the job they named in the last 30 minutes');
  e.say(STRANGER, 'WO-4985-1', { type: 'document', media: 'AAAA', mime: 'image/jpeg', fileName: 'IMG_1.jpg' });
  assert.equal(e.inFolder('FolderWalbrook01').length, 1, 'a photo sent as a file counts too');
  e.say(STRANGER, 'WO-4985-1', { type: 'document', media: 'AAAA', mime: 'application/pdf', fileName: 'quote.pdf' });
  assert.equal(e.inFolder('FolderWalbrook01').length, 1, 'other files are not moved');
  photo(e, e.dm, STRANGER, '2501 Woodland');
  assert.equal(e.inFolder('FolderWoodland01').length, 3, 'a private chat is never used');
  assert.ok(e.audit().some(a => a[3] === 'F1-261209-03' && a[4] === 'Photos added' && String(a[7] || a.join(' ')).includes('group member')));
  assert.deepEqual(e.trackerWrites, []);
});
