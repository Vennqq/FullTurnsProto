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
function env() { const e = makeEnv({ hqWorkOrders: HQ_JOBS() }); assert.equal(e.tick(), 'seeded'); return e; }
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

test('Board 5. David sends a photo captioned "2501 Woodland" straight to the bot → in that job\'s Drive folder, Docs Partial; the next photos without a caption follow', () => {
  const e = env();
  photo(e, e.dm, DAVID, '2501 Woodland before');
  photo(e, e.dm, DAVID);
  photo(e, e.dm, DAVID);
  assert.equal(e.inFolder('FolderWoodland01').length, 3);
  assert.equal(row(e, 'F1-261209-03')[HQC.docs], 'Partial');
  assert.match(e.hq.getSheetByName('WhatsApp Inbox').rows.at(-1)[10], /filed in F1-261209-03/);
  assert.equal(e.outboxRows().length, 0, 'never answers a direct message');
});

test('Board 6. Album: photos before the caption wait, then go with it; a text naming the WO # also works', () => {
  const e = env();
  photo(e, e.say, DAVID);
  photo(e, e.say, DAVID);
  assert.equal(e.inFolder('FolderWalbrook01').length, 0);
  photo(e, e.say, DAVID, 'WO-4985-1 after');
  assert.equal(e.inFolder('FolderWalbrook01').length, 3);
  e.dm(DAVID, 'F1-261209-09');
  photo(e, e.dm, DAVID);
  assert.equal(e.inFolder('FolderFontana01').length, 1);
});

test('Board 7. Not filed: a stranger\'s photo, a worker\'s photo sent directly (not in the group), and "4409 Moravia" (two units) until the unit is given', () => {
  const e = env();
  photo(e, e.dm, STRANGER, '2501 Woodland');
  photo(e, e.dm, '14105550101', '2501 Woodland');
  assert.equal(e.inFolder('FolderWoodland01').length, 0);
  photo(e, e.say, DAVID, '4409 Moravia');
  assert.equal(e.inFolder('FolderMoravia08').length + e.inFolder('FolderMoravia11').length, 0);
  photo(e, e.say, DAVID, '4409 Moravia unit 8');
  assert.equal(e.inFolder('FolderMoravia08').length, 2, 'the waiting photo goes too');
  assert.equal(e.inFolder('FolderMoravia11').length, 0);
});

test('Board 8. A worker in the group sends a photo captioned with their job → filed', () => {
  const e = env();
  photo(e, e.say, LUIS, '1808 walbrook kitchen');
  assert.equal(e.inFolder('FolderWalbrook01').length, 1);
  assert.deepEqual(e.trackerWrites, []);
});
