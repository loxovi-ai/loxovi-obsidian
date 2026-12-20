import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dueDate, formatDuration, groupOf, isoWithOffset, offsetClock, panelTime, summaryDate, transcriptDate } from '../src/format';
import { t } from '../src/i18n';

test('durations follow the proposal', () => {
  assert.equal(formatDuration(40, 'zh'), '40 秒');
  assert.equal(formatDuration(2700, 'zh'), '45 分钟');
  assert.equal(formatDuration(4080, 'zh'), '1 小时 8 分');
  assert.equal(formatDuration(7200, 'zh'), '2 小时');
  assert.equal(formatDuration(3599, 'zh'), '1 小时');
  assert.equal(formatDuration(40, 'en'), '40 sec');
  assert.equal(formatDuration(4080, 'en'), '1 hr 8 min');
});

test('dates: no zone name, no seconds, fixed tables', () => {
  const at = Date.parse('2026-12-18T02:15:00Z');
  assert.equal(summaryDate(at, 'Asia/Shanghai', 'zh'), '12月18日 周五 10:15');
  assert.equal(summaryDate(at, 'Asia/Shanghai', 'en'), 'Fri, Dec 18, 10:15');
  assert.equal(transcriptDate(at, 'Asia/Shanghai', 'zh'), '12月18日 10:15');
  assert.equal(isoWithOffset(at, 'Asia/Shanghai'), '2026-12-18T10:15:00+08:00');
  assert.equal(isoWithOffset(at, 'Asia/Kolkata'), '2026-12-18T07:45:00+05:30');
  assert.equal(isoWithOffset(at, 'UTC'), '2026-12-18T02:15:00+00:00');
  assert.equal(dueDate('2026-12-19', 'zh'), '12月19日');
  assert.equal(dueDate('next week', 'en'), 'next week');
});

test('transcript clocks', () => {
  assert.equal(offsetClock(12_000, false), '00:12');
  assert.equal(offsetClock(605_000, false), '10:05');
  assert.equal(offsetClock(12_000, true), '0:00:12');
  assert.equal(offsetClock(4_210_000, true), '1:10:10');
});

test('panel groups and times', () => {
  const tz = 'Asia/Shanghai';
  const now = Date.parse('2026-12-18T04:00:00Z'); // Fri 12:00 in Shanghai
  const at = (iso: string) => Date.parse(iso);
  assert.equal(groupOf(at('2026-12-18T01:00:00Z'), now, tz, 1), 'today');
  assert.equal(groupOf(at('2026-12-17T01:00:00Z'), now, tz, 1), 'yesterday');
  assert.equal(groupOf(at('2026-12-15T12:30:00Z'), now, tz, 1), 'thisWeek'); // Tue 20:30
  assert.equal(groupOf(at('2026-12-13T12:30:00Z'), now, tz, 1), 'earlier'); // Sun, before Monday
  assert.equal(groupOf(at('2026-12-13T12:30:00Z'), now, tz, 0), 'thisWeek'); // week starts Sunday
  assert.equal(panelTime(at('2026-12-18T02:15:00Z'), now, tz, 'zh', 1), '10:15');
  assert.equal(panelTime(at('2026-12-15T12:30:00Z'), now, tz, 'zh', 1), '周二 20:30');
  assert.equal(panelTime(at('2026-12-08T02:00:00Z'), now, tz, 'zh', 1), '12月8日');
  assert.equal(panelTime(at('2025-12-08T02:00:00Z'), now, tz, 'zh', 1), '2025年12月8日');
  assert.equal(panelTime(at('2025-12-08T02:00:00Z'), now, tz, 'en', 1), 'Dec 8, 2025');
});

test('speaker count copy', () => {
  assert.equal(t('note.speakerCount', { count: 3 }, 'zh'), '3 位说话人');
  assert.equal(t('note.speakerCount', { count: 3 }, 'en'), '3 speakers');
});
