import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_BY_DEFAULT_MAX, Listed, buildQueue, fallbackRange, compareRange, countFrom, dayKey, dayStart, defaultPreset, etaSeconds, etaText,
  fromDayKey, monthLabel, months, parseListPage, presetFrom, rangeDate, zonedMidnight,
} from '../src/range';

const SH = 'Asia/Shanghai', NY = 'America/New_York';
const at = (iso: string) => Date.parse(iso);
const rec = (id: string, iso: string, ready = true, revision = 1): Listed => ({ id, created: at(iso), ready, revision });

test('local midnight in the note timezone, including across DST', () => {
  assert.equal(new Date(zonedMidnight(2026, 11, 19, SH)).toISOString(), '2026-11-18T16:00:00.000Z');
  assert.equal(new Date(zonedMidnight(2026, 3, 8, NY)).toISOString(), '2026-03-08T05:00:00.000Z'); // EST before the 2 am switch
  assert.equal(new Date(zonedMidnight(2026, 3, 9, NY)).toISOString(), '2026-03-09T04:00:00.000Z'); // EDT
  assert.equal(new Date(dayStart(at('2026-12-19T01:30:00Z'), NY)).toISOString(), '2026-12-18T05:00:00.000Z');
  assert.equal(dayKey(at('2026-12-18T16:30:00Z'), SH), '2026-12-19');
  assert.equal(new Date(fromDayKey('2026-06-01', SH)).toISOString(), '2026-05-31T16:00:00.000Z');
  assert.ok(Number.isNaN(fromDayKey('', SH)));
});

test('presets become a fixed date when confirmed (design: Dec 19 → 7 days Dec 12, 30 days Nov 19, 3 months Sep 19)', () => {
  const now = at('2026-12-19T10:00:00+08:00');
  const day = (v: number | null) => v === null ? null : dayKey(v, SH);
  assert.equal(day(presetFrom('d7', now, SH)), '2026-12-12');
  assert.equal(day(presetFrom('d30', now, SH)), '2026-11-19');
  assert.equal(day(presetFrom('m3', now, SH)), '2026-09-19');
  assert.equal(presetFrom('all', now, SH), null);
  assert.equal(presetFrom('later', now, SH), now);
  // 3 months back from May 31 clamps to the end of February.
  assert.equal(day(presetFrom('m3', at('2026-05-31T12:00:00+08:00'), SH)), '2026-02-28');
  // Late evening in New York is already the next day in Shanghai: days follow the note timezone.
  const late = at('2026-12-19T23:30:00-05:00');
  assert.equal(dayKey(presetFrom('d7', late, NY) as number, NY), '2026-12-12');
  assert.equal(dayKey(presetFrom('d7', late, SH) as number, SH), '2026-12-13');
});

test('default range: everything up to 100 processed recordings, otherwise the last 30 days', () => {
  assert.equal(ALL_BY_DEFAULT_MAX, 100);
  assert.equal(defaultPreset(0), 'all');
  assert.equal(defaultPreset(100), 'all');
  assert.equal(defaultPreset(101), 'd30');
});

test('counts per day in the note timezone are exact and only include processed recordings', () => {
  const list = [
    rec('a', '2026-12-18T16:30:00Z'), // Dec 19 00:30 in Shanghai, Dec 18 in New York
    rec('b', '2026-12-18T15:30:00Z'), // Dec 18 23:30 in Shanghai
    rec('c', '2026-11-02T03:00:00Z'),
    rec('d', '2026-09-30T23:00:00Z', false), // still processing: never counted
  ];
  const dec19Sh = fromDayKey('2026-12-19', SH), dec19Ny = fromDayKey('2026-12-19', NY);
  assert.equal(countFrom(list, null), 3);
  assert.equal(countFrom(list, dec19Sh), 1);
  assert.equal(countFrom(list, dec19Ny), 0);
  assert.equal(countFrom(list, fromDayKey('2026-11-01', SH)), 3);
});

test('months run newest to oldest with empty months, and count the part in range', () => {
  const list = [rec('a', '2026-12-10T04:00:00Z'), rec('b', '2026-11-25T04:00:00Z'), rec('c', '2026-11-05T04:00:00Z'), rec('d', '2026-08-31T20:00:00Z')];
  const m = months(list, fromDayKey('2026-11-19', SH), SH);
  assert.deepEqual(m.map(x => [x.year, x.month, x.count, x.synced]), [[2026, 12, 1, 1], [2026, 11, 2, 1], [2026, 10, 0, 0], [2026, 9, 1, 0]]);
  // Aug 31 20:00 UTC is Sep 1 in Shanghai.
  assert.equal(months(list, null, 'UTC').at(-1)?.month, 8);
  assert.equal(monthLabel({ year: 2026, month: 12 }, true, 'zh'), '2026年12月');
  assert.equal(monthLabel({ year: 2026, month: 11 }, false, 'en'), 'Nov');
  assert.deepEqual(months([], null, SH), []);
});

test('estimated time: 0.5 s per recording on desktop, twice on phones, measured speed when known', () => {
  assert.equal(etaSeconds(61, false), 30.5);
  assert.equal(etaSeconds(61, true), 61);
  assert.equal(etaSeconds(100, true, 0.2), 20);
  assert.equal(etaText(etaSeconds(61, false), 'zh'), '不到 1 分钟');
  assert.equal(etaText(etaSeconds(61, true), 'zh'), '约 2 分钟');
  assert.equal(etaText(etaSeconds(521, false), 'zh'), '约 5 分钟');
  assert.equal(etaText(etaSeconds(521, true), 'en'), 'about 9 min');
  assert.equal(etaText(5400, 'zh'), '约 1.5 小时');
});

test('queue: in range, processed, newest first, once each, skipping notes already at that revision', () => {
  const list = [rec('old', '2026-10-01T00:00:00Z'), rec('new', '2026-12-01T00:00:00Z', true, 3), rec('mid', '2026-11-20T00:00:00Z', true, 2),
    rec('mid', '2026-11-20T00:00:00Z', true, 2), rec('wip', '2026-12-02T00:00:00Z', false)];
  const from = at('2026-11-01T00:00:00Z');
  assert.deepEqual(buildQueue(list, from, () => undefined).map(q => q.id), ['new', 'mid']);
  const have = (id: string) => ({ new: 3, mid: 1 } as Record<string, number>)[id];
  assert.deepEqual(buildQueue(list, from, have).map(q => q.id), ['mid']);
  assert.deepEqual(buildQueue(list, null, have).map(q => q.id), ['mid', 'old']);
  assert.deepEqual(buildQueue(list, from, have, true).map(q => q.id), ['new', 'mid']);
});

test('widening, narrowing and no change compare range starts', () => {
  assert.equal(compareRange(100, 50), 'wider');
  assert.equal(compareRange(100, null), 'wider');
  assert.equal(compareRange(null, 100), 'narrower');
  assert.equal(compareRange(50, 100), 'narrower');
  assert.equal(compareRange(null, null), 'same');
});

test('list pages are validated; unreadable dates sort oldest', () => {
  const page = parseListPage({ recordings: [{ id: 'a', created_at: '2026-12-01T00:00:00Z', ready: true, revision: '4' }, { id: 'b', created_at: 'x', ready: false }, { nope: 1 }], next_cursor: 'a' });
  assert.deepEqual(page, { items: [{ id: 'a', created: at('2026-12-01T00:00:00Z'), ready: true, revision: 4 }, { id: 'b', created: 0, ready: false, revision: 0 }], next: 'a' });
  assert.throws(() => parseListPage({ items: [] }));
  assert.equal(rangeDate(at('2025-06-01T00:00:00Z'), at('2026-12-19T00:00:00Z'), SH, 'zh'), '2025年6月1日');
  assert.equal(rangeDate(at('2026-11-18T16:00:00Z'), at('2026-12-19T00:00:00Z'), SH, 'en'), 'Nov 19');
});

test('no range in data.json: a 0.4 connection keeps everything; otherwise from the earliest note, or Not now', () => {
  const now = at('2026-12-19T10:00:00+08:00');
  // Upgrading from 0.4 (it synced everything): Everything, whatever notes exist or whether the index is ready yet.
  assert.deepEqual(fallbackRange(true, undefined, now, SH), { preset: 'all', from: null, chosenAt: now });
  assert.deepEqual(fallbackRange(true, at('2026-03-02T01:00:00Z'), now, SH), { preset: 'all', from: null, chosenAt: now });
  // A 0.5 writer whose data.json didn't sync (§6.8).
  assert.deepEqual(fallbackRange(false, at('2026-03-01T20:00:00Z'), now, SH), { preset: 'from', from: fromDayKey('2026-03-02', SH), chosenAt: now });
  assert.deepEqual(fallbackRange(false, undefined, now, SH), { preset: 'later', from: now, chosenAt: now });
});
