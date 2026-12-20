import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildIndex, excerpt, matches, rowButtonFace, rowButtonTarget, sorted, summaryBody, withoutHighlights } from '../src/library';
import { renderSummary } from '../src/render';
import { wrap } from '../src/notes';
import { recording } from './helpers';

const fm = (o: Record<string, unknown>) => ({ loxovi_device: 'mac-1', loxovi_revision: 7, ...o });

test('index pairs summary and transcript notes by loxovi_id, ignoring conflicts', () => {
  const index = buildIndex([
    { path: 'loxovi/a/2026-12/r1.md', basename: 'r1', mtime: 10, frontmatter: fm({ loxovi_id: 'r1', loxovi_kind: 'summary', aliases: ['周会'], date: '2026-12-18T10:15:00', loxovi_created: '2026-12-18T02:15:00Z', loxovi_duration: 2700, transcript: '[[r1.transcript|原文]]' }) },
    { path: 'moved/r1.transcript.md', basename: 'r1.transcript', mtime: 11, frontmatter: fm({ loxovi_id: 'r1', loxovi_kind: 'transcript', aliases: ['周会 · 原文'] }) },
    { path: 'loxovi/a/2026-12/_conflicts/r1-abc.md', basename: 'r1-abc', mtime: 99, frontmatter: fm({ loxovi_id: 'r1', loxovi_kind: 'summary', aliases: ['冲突'] }) },
    { path: 'loxovi/a/2026-12/r2.md', basename: 'r2', mtime: 20, frontmatter: fm({ loxovi_id: 'r2', loxovi_kind: 'summary', aliases: ['无原文'], date: '2026-12-19T09:00:00+08:00' }) },
    { path: 'notes/other.md', basename: 'other', mtime: 5, frontmatter: { clawchip_id: 'old', clawchip_mode: 'both' } },
  ]);
  assert.equal(index.size, 2);
  const r1 = index.get('r1')!;
  assert.equal(r1.title, '周会');
  assert.equal(r1.transcript?.path, 'moved/r1.transcript.md');
  assert.equal(r1.duration, 2700);
  assert.equal(r1.created, Date.parse('2026-12-18T02:15:00Z'));
  assert.equal(index.get('r2')!.hasTranscript, false);
  assert.deepEqual(sorted(index.values()).map(e => e.id), ['r2', 'r1']);
});

test('excerpt: first summary sentence, skipping marked highlights; search hits show their sentence', async () => {
  const note = await wrap(renderSummary(recording({ summary: '## 标记的重点\n\n- **★ 12:40 范围**\n  只做双笔记。\n\n## 决定\n\n- 总结和原文**各存一篇**。连接只有一种。\n- 阅读器放到第二期。' }),
    { lang: 'zh', timezone: 'Asia/Shanghai', origin: 'o', account: 'u', device: 'd', summaryBase: 'x', transcriptBase: 'x.transcript' }), '我的笔记');
  assert.ok(summaryBody(note).startsWith('## 标记的重点'));
  assert.ok(!withoutHighlights(summaryBody(note)).includes('★'));
  assert.equal(excerpt(note), '总结和原文各存一篇。');
  assert.equal(excerpt(note, '阅读器'), '阅读器放到第二期。');
  assert.equal(excerpt(note, '双笔记'), '只做双笔记。');
  const entry = { id: 'x', title: '产品周会', created: 0, duration: 0, hasTranscript: true };
  assert.equal(matches(entry, note, '周会 阅读器'), true);
  assert.equal(matches(entry, note, '用户一直在要原文'), false, 'transcripts are not searched');
  assert.equal(matches(entry, note, '整理原文排版样例'), false, 'action items are outside the summary body');
});

test('excerpt is empty when there is no summary', async () => {
  const note = await wrap(renderSummary(recording({ summary: '' }),
    { lang: 'en', timezone: 'UTC', origin: 'o', account: 'u', device: 'd', summaryBase: 'x', transcriptBase: 'x.transcript' }), 'My notes');
  assert.equal(excerpt(note), '');
});

test('panel "Transcript" button toggles back to the summary while that transcript is open', () => {
  // Owner report: after opening a transcript from the panel there was no way back from the panel.
  assert.equal(rowButtonTarget('rec_b2', null), 'transcript');
  assert.equal(rowButtonTarget('rec_b2', { id: 'rec_b2', kind: 'summary' }), 'transcript');
  assert.equal(rowButtonTarget('rec_b2', { id: 'rec_b2', kind: 'transcript' }), 'summary');
  // Another recording's transcript being open does not change this row's button.
  assert.equal(rowButtonTarget('rec_b2', { id: 'rec_a1', kind: 'transcript' }), 'transcript');
});

test('panel row button reads "← Summary" while the transcript is open, "Transcript" otherwise', () => {
  const onTranscript = rowButtonFace(rowButtonTarget('rec_b2', { id: 'rec_b2', kind: 'transcript' }));
  assert.deepEqual(onTranscript, { text: 'panel.row.summary', label: 'panel.row.summaryLabel', icon: 'arrow-left' });
  for (const active of [null, { id: 'rec_b2', kind: 'summary' as const }, { id: 'rec_a1', kind: 'transcript' as const }])
    assert.deepEqual(rowButtonFace(rowButtonTarget('rec_b2', active)), { text: 'panel.row.transcript', label: 'panel.row.transcriptLabel' });
});

test('row button copy exists in both languages', async () => {
  const { t } = await import('../src/i18n');
  assert.equal(t('panel.row.summary', {}, 'zh'), '总结');
  assert.equal(t('panel.row.summary', {}, 'en'), 'Summary');
  assert.equal(t('panel.row.summaryLabel', { title: 'A' }, 'zh'), '回到《A》的总结');
  assert.equal(t('panel.row.summaryLabel', { title: 'A' }, 'en'), 'Back to the summary of “A”');
});
