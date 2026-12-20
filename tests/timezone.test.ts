import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { SYSTEM_TIMEZONE, cityName, formatDateTime, matchesTimezone, resolveTimezone, timezoneChoices } from '../src/timezone';

test('follow system resolves the current zone while a fixed preference stays fixed', () => {
  assert.equal(resolveTimezone(SYSTEM_TIMEZONE, 'Asia/Singapore'), 'Asia/Singapore');
  assert.equal(resolveTimezone(SYSTEM_TIMEZONE, 'America/New_York'), 'America/New_York');
  assert.equal(resolveTimezone('Asia/Singapore', 'America/New_York'), 'Asia/Singapore');
  assert.throws(() => resolveTimezone('Not/A_Zone'), RangeError);
});

test('picker supports system, UTC, city search and existing IANA aliases', () => {
  const choices = timezoneChoices('US/Pacific', 'zh');
  assert.equal(choices[0].value, SYSTEM_TIMEZONE);
  assert.equal(choices[1].value, 'UTC');
  assert.equal(choices[2].value, 'Asia/Shanghai');
  assert(choices.some(c => c.value === 'US/Pacific'));
  assert.equal(new Set(choices.map(c => c.value)).size, choices.length);
});

test('picker: one language per row, search in both (design §15)', () => {
  const now = new Date('2026-12-20T00:00:00Z');
  const zh = timezoneChoices(SYSTEM_TIMEZONE, 'zh', now, 'Asia/Shanghai');
  const en = timezoneChoices(SYSTEM_TIMEZONE, 'en', now, 'Asia/Shanghai');
  assert.deepEqual(zh[0], { ...zh[0], city: '跟随系统 · 上海', offset: 'GMT+8' });
  assert.equal(en[0].city, 'System · Shanghai');
  const shanghai = zh.find(c => c.value === 'Asia/Shanghai')!;
  assert.deepEqual([shanghai.city, shanghai.id, shanghai.offset], ['上海', 'Asia/Shanghai', 'GMT+8']);
  assert.equal(en.find(c => c.value === 'Asia/Shanghai')!.city, 'Shanghai');
  const utc = en.find(c => c.value === 'UTC')!;
  assert.equal(utc.id, '', 'UTC is not repeated');
  for (const query of ['北京', 'beijing', 'Beijing', '上海', 'shanghai', 'asia/shang', 'China', '中国']) {
    assert(zh.filter(c => matchesTimezone(c, query)).some(c => c.value === 'Asia/Shanghai'), query);
    assert(en.filter(c => matchesTimezone(c, query)).some(c => c.value === 'Asia/Shanghai'), query);
  }
  assert(zh.filter(c => matchesTimezone(c, '纽约')).some(c => c.value === 'America/New_York'));
  assert(zh.filter(c => matchesTimezone(c, 'new york')).some(c => c.value === 'America/New_York'));
  assert(!zh.some(c => /Beijing|北京/.test(c.city)), 'no mixed-language labels');
  // The settings button uses the same table as the picker.
  assert.equal(cityName('Asia/Shanghai', 'en'), 'Shanghai');
  assert.equal(cityName('Asia/Shanghai', 'zh'), '上海');
  assert.equal(cityName('Asia/Calcutta', 'en'), 'Kolkata');
  assert.equal(cityName('Asia/Kathmandu', 'zh'), 'Kathmandu');
  assert.equal(zh.filter(c => c.city === '加尔各答').length, 1, 'Calcutta alias not listed twice');
});

test('display uses the recording date DST offset and crosses local month boundaries', () => {
  assert.match(formatDateTime('2026-01-15T12:00:00Z', 'America/New_York', 'en-US'), /GMT-5/);
  assert.match(formatDateTime('2026-07-15T12:00:00Z', 'America/New_York', 'en-US'), /GMT-4/);
  const instant = '2026-03-01T00:30:00Z';
  assert.match(formatDateTime(instant, 'America/Los_Angeles', 'en-US'), /Feb 28, 2026/);
  assert.match(formatDateTime(instant, 'Asia/Singapore', 'en-US'), /Mar 1, 2026/);
});
