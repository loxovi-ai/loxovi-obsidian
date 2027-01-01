import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { UserError, getLang, setLang, t } from '../src/i18n';
import { langFromObsidian, langOfDuration, noteLang, uiLang } from '../src/language';
import { buildIndex, latestNoteLang } from '../src/library';
import { carryChecks, taskText } from '../src/notes';
import { APIError, NetworkError, errorText, writeRecording } from '../src/sync';
import { connectError } from '../src/flow';
import { MemoryFiles, recording, seg, settings } from './helpers';

// ---- interface language (design §13, L2, L7) ----

test('auto: Obsidian zh and zh-TW → Chinese; ja, en and anything else → English', () => {
  for (const code of ['zh', 'zh-TW', 'zh-tw', 'ZH']) assert.equal(langFromObsidian(code), 'zh', code);
  for (const code of ['en', 'en-GB', 'ja', 'ko', 'fr', 'de', 'es', 'pt-BR', 'ru', '', undefined, null]) assert.equal(langFromObsidian(code), 'en', String(code));
  assert.equal(uiLang('auto', () => 'zh'), 'zh');
  assert.equal(uiLang('auto', () => 'zh-TW'), 'zh');
  assert.equal(uiLang('auto', () => 'ja'), 'en');
  assert.equal(uiLang('auto', () => 'en'), 'en');
  assert.equal(uiLang(undefined, () => 'zh'), 'zh', 'missing setting = Auto');
});

test('auto: getLanguage() failing or empty → English', () => {
  assert.equal(uiLang('auto', () => { throw new Error('no API'); }), 'en');
  assert.equal(uiLang('auto', () => ''), 'en');
  assert.equal(uiLang('auto', () => undefined as unknown as string), 'en');
});

test('a manual choice wins over Obsidian’s language', () => {
  let asked = 0;
  const obsidian = (code: string) => () => { asked++; return code; };
  assert.equal(uiLang('zh', obsidian('en')), 'zh');
  assert.equal(uiLang('zh', obsidian('ja')), 'zh');
  assert.equal(uiLang('en', obsidian('zh')), 'en');
  assert.equal(uiLang('en', obsidian('zh-TW')), 'en');
  assert.equal(asked, 0, 'a fixed choice does not even read Obsidian’s language');
});

test('switching language changes text at once, including errors created before the switch', () => {
  const before = getLang();
  try {
    setLang('zh');
    const error = new UserError('error.noteChanged');
    assert.equal(errorText(error), '同步时笔记被改动了。再同步一次，你的修改会保留。');
    setLang('en');
    assert.equal(errorText(error), 'A note changed during sync. Sync again — your edit will be kept.');
    assert.equal(t('command.syncNow'), 'Sync now');
    setLang('zh');
    assert.equal(t('command.syncNow'), '立即同步');
  } finally { setLang(before); }
});

// ---- note language (design §14, L3) ----

test('note language: data.json, then this device’s 0.5 value, then the latest note, then the interface', () => {
  assert.deepEqual(noteLang('en', 'zh', 'zh', 'zh'), { lang: 'en', source: 'vault' });
  assert.deepEqual(noteLang(undefined, 'zh', 'en', 'en'), { lang: 'zh', source: 'legacy' });
  assert.deepEqual(noteLang(undefined, undefined, 'en', 'zh'), { lang: 'en', source: 'notes' });
  assert.deepEqual(noteLang(undefined, undefined, undefined, 'zh'), { lang: 'zh', source: 'ui' });
  assert.deepEqual(noteLang('fr', 'xx', undefined, 'en'), { lang: 'en', source: 'ui' }, 'unknown values are ignored');
});

test('note language from the vault: the duration property of the newest loxovi note', () => {
  assert.equal(langOfDuration('45 分钟'), 'zh');
  assert.equal(langOfDuration('1 小时 8 分'), 'zh');
  assert.equal(langOfDuration('40 秒'), 'zh');
  assert.equal(langOfDuration('45 min'), 'en');
  assert.equal(langOfDuration('1 hr 8 min'), 'en');
  assert.equal(langOfDuration('40 sec'), 'en');
  assert.equal(langOfDuration(''), undefined);
  assert.equal(langOfDuration(45), undefined);
  const note = (path: string, mtime: number, duration: string) => ({ path, basename: path, mtime,
    frontmatter: { loxovi_id: path, loxovi_kind: 'summary', duration, loxovi_created: '2026-12-18T02:15:00.000Z' } });
  assert.equal(latestNoteLang(buildIndex([note('a', 1, '45 分钟'), note('b', 3, '12 min'), note('c', 2, '3 分钟')])), 'en');
  assert.equal(latestNoteLang(buildIndex([])), undefined);
});

/** 0.5.0 output for the same recordings, captured from commit 1c1fe7c8 before any 0.6 change. */
const golden = JSON.parse(readFileSync(new URL('./fixtures/notes-0.5.0.json', import.meta.url), 'utf8')) as Record<string, { body: string }>;
const cases = {
  basic: recording(),
  untitled: recording({ id: 'rec_untitled', title: '  ' }),
  plain: recording({ id: 'rec_plain', transcript_segments: [], transcript: '第一句。第二句！Third sentence. Fourth?' }),
  long: recording({ id: 'rec_long', duration_seconds: 4000, transcript_segments: [seg(1, 5, 'a'), seg(2, 700, 'b'), seg(0, 3700, 'c')] }),
  short: recording({ id: 'rec_short', duration_seconds: 40, transcript_segments: [seg(1, 5, 'one speaker only')] }),
  noSummary: recording({ id: 'rec_nosum', summary: '', summary_meta: { action_items: [{ text: 'x', due: 'next week' }] } }),
};

test('notes are byte-identical to 0.5.0 in both note languages (copy changes touch the interface only)', async () => {
  let compared = 0;
  for (const lang of ['zh', 'en'] as const) for (const [name, r] of Object.entries(cases)) {
    const files = new MemoryFiles();
    await writeRecording(files, r, settings({ lang }));
    for (const [path, body] of files.data) {
      assert.equal(body, golden[`${lang}/${name}/${path}`]?.body, `${lang}/${name}/${path}`);
      compared++;
    }
  }
  assert.equal(compared, Object.keys(golden).length);
});

test('upgrade from 0.5.0: Chinese notes, English interface now — nothing is rewritten', async () => {
  // 0.5.0 wrote these with its device-local noteLang = zh.
  const files = new MemoryFiles();
  const records = Object.values(cases);
  for (const r of records) await writeRecording(files, r, settings({ lang: 'zh' }));
  const before = new Map(files.data);
  // 0.6.0 on the same device: data.json has no note language yet; Obsidian is now English.
  const resolved = noteLang(undefined, 'zh', undefined, uiLang('auto', () => 'en'));
  assert.deepEqual(resolved, { lang: 'zh', source: 'legacy' });
  // The same device without the old value would still read the vault's notes.
  const index = buildIndex([...files.data].filter(([p]) => !p.endsWith('.transcript.md')).map(([path], i) => ({
    path, basename: path, mtime: i, frontmatter: { loxovi_id: path, loxovi_kind: 'summary', duration: /^duration: "(.*)"$/m.exec(files.data.get(path)!)![1] } })));
  assert.equal(noteLang(undefined, undefined, latestNoteLang(index), 'en').lang, 'zh');
  // Incremental sync and replays of the same revisions write nothing.
  const results: string[] = [];
  for (const r of records) await writeRecording(files, r, settings({ lang: resolved.lang }), false, (_k, _p, result) => results.push(result));
  assert(results.every(r => r === 'skipped'), results.join());
  assert.deepEqual(files.data, before, 'zero notes changed');
  // Even a forced rewrite (re-export) in the same language changes no byte.
  const forced: string[] = [];
  for (const r of records) await writeRecording(files, r, settings({ lang: resolved.lang }), true, (_k, _p, result) => forced.push(result));
  assert(forced.every(r => r === 'unchanged'), forced.join());
  assert.deepEqual(files.data, before);
});

test('changing the note language affects only new notes until re-export', async () => {
  const files = new MemoryFiles();
  await writeRecording(files, recording(), settings({ lang: 'zh' }));
  const old = new Map(files.data);
  // Note language → English: an incremental sync of the same revision leaves the note alone…
  await writeRecording(files, recording(), settings({ lang: 'en' }));
  assert.deepEqual(files.data, old);
  // …a new recording is written in English.
  await writeRecording(files, recording({ id: 'rec_new' }), settings({ lang: 'en' }));
  assert.match(files.data.get('loxovi/' + [...files.data.keys()].find(p => p.includes('rec_new.md'))!.split('loxovi/')[1])!, /^## Summary$/m);
  // …and re-export rewrites the old one in English, keeping the user's area (## 我的笔记) untouched.
  const path = [...old.keys()].find(p => p.endsWith('rec_8f2c.md'))!;
  await writeRecording(files, recording(), settings({ lang: 'en' }), true);
  const rewritten = files.data.get(path)!;
  assert.match(rewritten, /^## Summary$/m);
  assert.match(rewritten, /^## Action items$/m);
  assert.match(rewritten, /^## 我的笔记$/m, 'the personal area is never rewritten');
});

// ---- ticks (design §14: fix before re-export can switch language) ----

test('task text ignores the due date in either language', () => {
  assert.equal(taskText(' 整理原文排版样例 — 林舟（12月19日）'), ' 整理原文排版样例 — 林舟');
  assert.equal(taskText(' 整理原文排版样例 — 林舟 (Dec 19)'), ' 整理原文排版样例 — 林舟');
  assert.equal(taskText(' 整理原文排版样例 — 林舟'), ' 整理原文排版样例 — 林舟');
});

test('re-export in the other note language keeps every tick, including tasks with due dates', async () => {
  const files = new MemoryFiles();
  await writeRecording(files, recording(), settings({ lang: 'zh' }));
  const path = [...files.data.keys()].find(p => p.endsWith('rec_8f2c.md'))!;
  const zh = files.data.get(path)!;
  assert.match(zh, /- \[ \] 整理原文排版样例 — 林舟（12月19日）/);
  files.data.set(path, zh.replace('- [ ] 整理原文排版样例', '- [x] 整理原文排版样例').replace('- [ ] 在 iPhone 上实测', '- [/] 在 iPhone 上实测'));
  const results: string[] = [];
  await writeRecording(files, recording(), settings({ lang: 'en' }), true, (_k, _p, r) => results.push(r));
  assert.deepEqual(results, ['updated', 'updated'], 'intact notes are rewritten, not sent to _conflicts');
  const en = files.data.get(path)!;
  assert.match(en, /^- \[x\] 整理原文排版样例 — 林舟 \(Dec 19\)$/m);
  assert.match(en, /^- \[\/\] 在 iPhone 上实测 — Alice \(Dec 22\)$/m);
  // And back to Chinese.
  await writeRecording(files, recording(), settings({ lang: 'zh' }), true);
  assert.match(files.data.get(path)!, /^- \[x\] 整理原文排版样例 — 林舟（12月19日）$/m);
  assert.match(files.data.get(path)!, /^- \[\/\] 在 iPhone 上实测 — Alice（12月22日）$/m);
});

test('ticks: an exact line wins; a moved due date still matches; each tick is used once', () => {
  assert.equal(carryChecks('- [x] A（12月19日）\n- [ ] A（12月20日）', '- [ ] A (Dec 20)\n- [ ] A (Dec 19)'), '- [x] A (Dec 20)\n- [ ] A (Dec 19)');
  assert.equal(carryChecks('- [x] A (Dec 19)\n- [ ] A (Dec 20)', '- [ ] A (Dec 20)\n- [ ] A (Dec 19)'), '- [ ] A (Dec 20)\n- [x] A (Dec 19)', 'exact first');
  assert.equal(carryChecks('- [x] A (Dec 19)', '- [ ] A (Dec 21)'), '- [x] A (Dec 21)');
  assert.equal(carryChecks('- [x] A', '- [ ] B'), '- [ ] B');
});

// ---- copy ----

test('English plurals (design §6)', () => {
  assert.equal(t('syncRange.summary', { n: 1, date: 'Dec 18' }, 'en'), '1 recording will sync (since Dec 18)');
  assert.equal(t('syncRange.summary', { n: 61, date: 'Nov 19' }, 'en'), '61 recordings will sync (since Nov 19)');
  assert.equal(t('syncRange.summaryAll', { n: 1 }, 'en'), '1 recording will sync');
  assert.equal(t('syncRange.change.wider', { n: 1 }, 'en'), '1 older recording will be added');
  assert.equal(t('syncRange.change.narrowerBody', { n: 1 }, 'en'), 'The 1 older note already in your vault stays as it is and no longer updates.');
  assert.equal(t('confirm.stopHere.body', { n: 1, date: 'Nov 28' }, 'en').startsWith('The 1 recording already synced stays'), true);
  assert.equal(t('notice.historyDone', { n: 1 }, 'en'), 'loxovi: 1 past recording synced.');
  assert.equal(t('panel.olderNotSyncedCount', { n: 1, date: 'Nov 19' }, 'en'), '1 recording before Nov 19 isn’t synced.');
  assert.equal(t('syncRange.summary', { n: '\u0000', __n: 1, date: 'Dec 18' }, 'en'), '\u0000 recording will sync (since Dec 18)', 'bold placeholder keeps the count');
  assert.equal(t('syncRange.summary', { n: 1, date: '12月18日' }, 'zh'), '将同步 1 条录音（12月18日以来）');
});

test('range descriptions name only the date (L6)', () => {
  assert.equal(t('settings.rangeDesc', { date: 'Nov 19', n: 61 }, 'en'), 'Since Nov 19 · 61 synced. New recordings always sync.');
  assert.equal(t('settings.rangeDesc', { date: '11月19日', n: 61 }, 'zh'), '从 11月19日开始，已同步 61 条。新录音始终同步。');
  assert.equal(t('syncRange.change.now', { date: '11月19日', n: 61 }, 'zh'), '现在：从 11月19日开始，已同步 61 条。新录音始终同步。');
  assert.equal(t('connect.step1', {}, 'zh'), '在 loxovi App 里：我 → 已连接的应用 → 连接新应用');
  assert.equal(t('connect.step2', {}, 'en'), 'Check the code, then tap Allow connection');
});

test('errors: 12 bilingual messages instead of English-only ones', () => {
  const before = getLang();
  try {
    setLang('zh');
    assert.equal(errorText(new APIError(401, 'invalid, expired or revoked integration token')), '连接已过期或被断开。');
    assert.equal(errorText(new APIError(403, 'connection does not allow this content mode')), '这个连接没有读取录音的权限。');
    // Not the service's own words (a proxy, a sign-in page): says nothing about the connection.
    assert.equal(errorText(new APIError(401)), 'loxovi 返回出错（401），请稍后再试。');
    assert.equal(errorText(new APIError(404)), 'loxovi 返回出错（404），请稍后再试。');
    assert.equal(errorText(new NetworkError('x')), '连不上 loxovi，检查网络后重试');
    assert.equal(errorText(new UserError('error.folderInTheWay', { path: 'loxovi/a.md' })), '有个文件夹占了笔记的位置：loxovi/a.md');
    setLang('en');
    assert.equal(errorText(new APIError(500)), 'loxovi returned an error (500). Try again later.');
    assert.equal(errorText(new UserError('error.unreadable', {}, 'Unsupported change feed response.')), 'loxovi sent data this version can’t read. Update the plugin or try again later.');
    // Connect dialog keeps its own copy for these.
    assert.equal(connectError(new UserError('error.notBoth'), 'email'), 'This token can’t read both summaries and transcripts. Connect with email or the QR code instead.');
    assert.equal(connectError(new UserError('error.unreadable'), 'qr'), 'Couldn’t connect. Try again.');
  } finally { setLang(before); }
});

test('every key has both languages and no English-only text is left in Chinese', () => {
  const src = readFileSync(new URL('../src/i18n.ts', import.meta.url), 'utf8');
  const keys = [...src.slice(src.indexOf('const en = {'), src.indexOf('const zh:')).matchAll(/^ {2}'([^']+)':/gm)].map(m => m[1]);
  assert(keys.length > 230, String(keys.length));
  const allowedLatin = /^(loxovi|Obsidian|App|cci_|_conflicts|HTTPS|Beijing|Mac|Apple|English|\{\w+\}|[\s\d…·→“”"/:：，。、（）()\-—_.?]+)$/;
  for (const key of keys) {
    const zh = t(key as never, {}, 'zh').replace(/\{\w+\}/g, '').replace('hello@loxovi.ai', '');
    assert(zh, key);
    // Chinese copy may name the brand, Obsidian, App, placeholders and a few proper nouns, nothing else in Latin script.
    for (const word of zh.match(/[A-Za-z_][A-Za-z_]*/g) ?? []) assert(allowedLatin.test(word) || word === 'Inbox' || word === 'cci', `${key}: ${word}`);
  }
});
