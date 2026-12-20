import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NoteContext, joinText, renderSummary, renderTranscript, sentenceParagraphs, speakers, transcriptBody } from '../src/render';
import { parseRecording, parseSegments } from '../src/parse';
import { recording, seg } from './helpers';

const ctx = (o: Partial<NoteContext> = {}): NoteContext => ({ lang: 'zh', timezone: 'Asia/Shanghai', origin: 'https://api.claw-chip.com', account: 'user-1',
  device: 'mac-3f9c', summaryBase: 'rec_8f2c', transcriptBase: 'rec_8f2c.transcript', ...o });

test('summary note matches the proposal layout', () => {
  const out = renderSummary(recording(), ctx());
  assert.equal(out, `---
date: 2026-12-18T10:15:00
duration: "45 分钟"
speakers: ["Alice", "说话人 2"]
transcript: "[[rec_8f2c.transcript|原文]]"
tags: [loxovi]
aliases: ["产品周会 — Obsidian 插件"]
cssclasses: [loxovi-note]
loxovi_id: "rec_8f2c"
loxovi_kind: summary
loxovi_account: "user-1"
loxovi_origin: "https://api.claw-chip.com"
loxovi_created: "2026-12-18T02:15:00.000Z"
loxovi_revision: 7
loxovi_duration: 2700
loxovi_device: "mac-3f9c"
---

# 产品周会 — Obsidian 插件

12月18日 周五 10:15 · 45 分钟 · [[rec_8f2c.transcript|查看原文]]

## 总结

### 标记的重点

**★ 12:40 第一期范围**
只做双笔记。

### 决定

- 总结和原文各存一篇笔记，互相链接。

## 待办

- [ ] 整理原文排版样例 — 林舟（12月19日）
- [ ] 在 iPhone 上实测 — Alice（12月22日）

`);
});

test('summary in English, without transcript, keeps the server summary verbatim', () => {
  const r = recording({ transcript: '', transcript_segments: [], summary: '## Marked highlights\n\n★ 0:12 Scope', summary_meta: { action_items: [{ text: 'Ship', due: 'Friday' }] } });
  const out = renderSummary(r, ctx({ lang: 'en', timezone: 'America/New_York' }));
  assert.match(out, /^date: 2026-12-17T21:15:00$/m);
  assert.match(out, /^loxovi_created: "2026-12-18T02:15:00.000Z"$/m);
  assert.doesNotMatch(out, /^transcript:/m);
  assert.doesNotMatch(out, /^speakers:/m);
  assert.match(out, /\n\nThu, Dec 17, 21:15 · 45 min\n\n## Summary\n\n## Marked highlights\n\n★ 0:12 Scope\n\n## Action items\n\n- \[ \] Ship \(Friday\)\n/);
});

test('transcript note: speakers, times, back link, publish: false', () => {
  const out = renderTranscript(recording(), ctx());
  assert.match(out, /^summary: "\[\[rec_8f2c\|产品周会 — Obsidian 插件\]\]"$/m);
  assert.match(out, /^aliases: \["产品周会 — Obsidian 插件 · 原文"\]$/m);
  assert.match(out, /^cssclasses: \[loxovi-note, loxovi-transcript\]$/m);
  assert.match(out, /^publish: false$/m);
  assert.match(out, /^loxovi_kind: transcript$/m);
  assert.ok(out.includes('\n# 产品周会 — Obsidian 插件 · 原文\n\n[[rec_8f2c|← 回到总结]] · 12月18日 10:15 · 45 分钟 · 2 位说话人\n\n'));
  assert.ok(out.endsWith('**Alice** · 00:12\n我们先过一下 Obsidian 插件。\n\n**说话人 2** · 00:31\n用户一直在要原文。\n\n**Alice** · 01:05\n所以这次原文单独一篇。\n\n'));
});

test('consecutive sentences merge; a 2-minute run or a 10-minute boundary starts a new paragraph', () => {
  const r = recording({ duration_seconds: 1500, transcript_segments: [
    seg(1, 0, 'A one.'), seg(1, 30, 'A two.'), seg(1, 130, 'A three.'), seg(2, 140, '乙。'), seg(2, 590, '跨'), seg(2, 605, '过边界'), seg(1, 1210, 'Late.'),
  ] });
  const { body } = transcriptBody(r, 'zh');
  assert.equal(body, '**说话人 1** · 00:00\nA one. A two.\n\n**说话人 1** · 02:10\nA three.\n\n**说话人 2** · 02:20\n乙。\n\n**说话人 2** · 09:50\n跨\n\n### 10:00\n\n**说话人 2** · 10:05\n过边界\n\n### 20:00\n\n**说话人 1** · 20:10\nLate.\n\n');
});

test('recordings of an hour or more use h:mm:ss everywhere', () => {
  const r = recording({ duration_seconds: 4000, transcript_segments: [seg(1, 5, '开始'), seg(2, 3605, '一小时后'), seg(1, 3900, '更后')] });
  const { body } = transcriptBody(r, 'zh');
  assert.equal(body, '**说话人 1** · 0:00:05\n开始\n\n### 1:00:00\n\n**说话人 2** · 1:00:05\n一小时后\n\n**说话人 1** · 1:05:00\n更后\n\n');
});

test('times but no speakers: **mm:ss** paragraphs of about a minute', () => {
  const r = recording({ transcript_segments: [seg(0, 12, '第一句。'), seg(0, 40, '第二句。'), seg(0, 75, '第三句。')] });
  const { body, speakerCount } = transcriptBody(r, 'zh');
  assert.equal(speakerCount, 0);
  assert.equal(body, '**00:12**\n第一句。第二句。\n\n**01:15**\n第三句。\n\n');
  // One known speaker counts as no speaker split too.
  const one = transcriptBody(recording({ transcript_segments: [seg(1, 0, 'a'), seg(1, 70, 'b')] }), 'zh');
  assert.equal(one.body, '**00:00**\na\n\n**01:10**\nb\n\n');
});

test('empty transcript_segments falls back to the plain transcript text', () => {
  const r = recording({ transcript_segments: [], transcript: '第一句。第二句！第三句？第四句。第五句。第六句。\n# 不是标题 [[链接]]' });
  const out = renderTranscript(r, ctx());
  assert.ok(out.includes('[[rec_8f2c|← 回到总结]] · 12月18日 10:15 · 45 分钟\n\n*这条录音没有说话人和时间信息，原文按句子分段。*\n\n第一句。第二句！第三句？第四句。第五句。\n\n第六句。\\# 不是标题 \\[\\[链接\\]\\]\n\n'));
  assert.doesNotMatch(out, /```/);
  assert.doesNotMatch(out, /^speakers:/m);
  assert.doesNotMatch(out, /^### /m);
});

test('transcript text is escaped and cannot forge headings, links or markers', () => {
  const r = recording({ transcript_segments: [seg(1, 0, '# 标题 <!-- loxovi:personal-notes --> [[x]]', '**Eve** [[y]]'), seg(2, 5, '- 列表')] });
  const out = renderTranscript(r, ctx());
  assert.ok(out.includes('**\\*\\*Eve\\*\\* \\[\\[y\\]\\]** · 00:00\n\\# 标题 &lt;!-- loxovi:personal-notes --&gt; \\[\\[x\\]\\]'));
  assert.ok(out.includes('**说话人 2** · 00:05\n\\- 列表'));
  assert.equal(out.split('<!-- loxovi:').length, 1);
  // Frontmatter keeps the raw name, safely quoted.
  assert.match(out, /^speakers: \["\*\*Eve\*\* \[\[y\]\]", "说话人 2"\]$/m);
});

test('templates are deterministic: same input, byte-identical output', () => {
  for (let i = 0; i < 3; i++) {
    assert.equal(renderSummary(recording(), ctx()), renderSummary(recording(), ctx()));
    assert.equal(renderTranscript(recording(), ctx()), renderTranscript(recording(), ctx()));
  }
  // Order of segments in the response doesn't matter.
  const shuffled = recording({ transcript_segments: [...recording().transcript_segments!].reverse() });
  assert.equal(renderTranscript(shuffled, ctx()), renderTranscript(recording(), ctx()));
});

test('helpers: joining text, sentence paragraphs, speaker list', () => {
  assert.equal(joinText(['Hello.', 'World', '你好。', '再见']), 'Hello. World你好。再见');
  assert.deepEqual(sentenceParagraphs('a. b. c. d. e. f.'), ['a. b. c. d. e.', 'f.']);
  assert.equal(sentenceParagraphs('长'.repeat(250)).length, 1);
  assert.deepEqual(speakers([seg(2, 5, 'x'), seg(1, 0, 'y', 'Alice'), seg(0, 1, 'z')], 'en'), ['Alice', 'Speaker 2']);
});

test('parsing: segments are validated; [] or missing means plain-text fallback', () => {
  assert.deepEqual(parseSegments(undefined), []);
  assert.deepEqual(parseSegments([{ text: 'ok', start_ms: 5, speaker_index: 0, speaker_name: 'ignored' }, { text: 1 }, null]),
    [{ speaker: '', speaker_index: 0, speaker_name: '', start_ms: 5, end_ms: 5, text: 'ok' }]);
  const raw = { id: 'r1', title: 't', created_at: '2026-12-18T02:15:00Z', revision: '3', ready: true, mode: 'both', status: 'completed', summary_state: 'completed',
    duration_seconds: 10, summary: 's', transcript: 'x', transcript_segments: [], summary_meta: { action_items: [{ text: 'a' }, { nope: 1 }] } };
  const r = parseRecording(raw, 'r1');
  assert.deepEqual(r.transcript_segments, []);
  assert.equal(r.summary_meta?.action_items?.length, 1);
  assert.throws(() => parseRecording({ ...raw, mode: 'summary' }, 'r1'));
  assert.throws(() => parseRecording({ ...raw, id: 'other' }, 'r1'));
  assert.equal(parseRecording({ ...raw, ready: false, summary: undefined, transcript: undefined }, 'r1').ready, false);
});

test('summary and transcript write the same date, without a UTC offset', () => {
  const dateOf = (s: string) => /^date: (.*)$/m.exec(s)?.[1];
  for (const timezone of ['Asia/Shanghai', 'America/New_York']) {
    const summary = dateOf(renderSummary(recording(), ctx({ timezone })));
    const transcript = dateOf(renderTranscript(recording(), ctx({ timezone })));
    assert.ok(summary && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/.test(summary), `summary date ${summary}`);
    assert.equal(transcript, summary);
  }
});
