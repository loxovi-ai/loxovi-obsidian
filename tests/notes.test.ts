import { test } from 'node:test';
import assert from 'node:assert/strict';
import { carryChecks, digest, normalizeChecks, restamp, split, wrap, writeNote } from '../src/notes';
import { notePaths, writeRecording } from '../src/sync';
import { MemoryFiles, recording, settings } from './helpers';

const myNotes = '我的笔记';

test('ticking tasks is not an edit: checksum ignores task state', async () => {
  assert.equal(normalizeChecks('- [x] a\n  - [X] b\n* [/] c\n- [ ] d\ntext [x] e'), '- [ ] a\n  - [ ] b\n* [ ] c\n- [ ] d\ntext [x] e');
  const note = await wrap('---\nloxovi_revision: 1\n---\n\n- [ ] a\n', myNotes);
  const ticked = note.replace('- [ ] a', '- [x] a');
  assert.equal((await split(ticked))?.intact, true);
  assert.equal((await split(note.replace('- [ ] a', '- [ ] b')))?.intact, false);
  assert.ok(note.endsWith(`\n<!-- loxovi:sha256:${await digest('---\nloxovi_revision: 1\n---\n\n- [ ] a\n')} -->\n<!-- loxovi:personal-notes -->\n\n## 我的笔记\n\n`));
});

test('rewrites keep the user’s ticks, matched by task text', () => {
  const before = '- [x] 甲 — A\n- [ ] 乙\n- [/] 丙\n- [x] 丁';
  const after = '- [ ] 乙\n- [ ] 甲 — A\n- [ ] 丙\n- [ ] 新';
  assert.equal(carryChecks(before, after), '- [ ] 乙\n- [x] 甲 — A\n- [/] 丙\n- [ ] 新');
});

test('a new revision rewrites an intact note, keeping ticks and My notes', async () => {
  const files = new MemoryFiles();
  const s = settings();
  await writeRecording(files, recording(), s);
  const path = (await notePaths(recording(), s)).summary;
  const user = files.data.get(path)!.replace('- [ ] 整理原文排版样例', '- [x] 整理原文排版样例') + '我的想法\n';
  files.data.set(path, user);
  const conflicts = await writeRecording(files, recording({ revision: '8', title: '新标题' }), s);
  assert.equal(conflicts, 0);
  const now = files.data.get(path)!;
  assert.match(now, /^# 新标题$/m);
  assert.match(now, /^- \[x\] 整理原文排版样例/m);
  assert.ok(now.endsWith('## 我的笔记\n\n我的想法\n'));
  assert.equal((await split(now))?.intact, true);
});

test('an edited generated section is kept; the new version goes to _conflicts once', async () => {
  const files = new MemoryFiles();
  const s = settings();
  await writeRecording(files, recording(), s);
  const paths = await notePaths(recording(), s);
  files.data.set(paths.transcript, files.data.get(paths.transcript)!.replace('用户一直在要原文。', '我改了这句。'));
  const edited = files.data.get(paths.transcript);
  assert.equal(await writeRecording(files, recording({ revision: '8' }), s), 1);
  assert.equal(files.data.get(paths.transcript), edited);
  const copies = [...files.data.keys()].filter(k => k.includes('/_conflicts/'));
  assert.equal(copies.length, 1);
  assert.match(copies[0], /\/_conflicts\/rec_8f2c\.transcript-[a-f0-9]{16}\.md$/);
  // Replaying the same revision (e.g. after a crash) doesn't make another copy.
  assert.equal(await writeRecording(files, recording({ revision: '8' }), s, true), 0);
  assert.equal([...files.data.keys()].filter(k => k.includes('/_conflicts/')).length, 1);
  // The summary was untouched by the transcript edit and was updated normally.
  assert.equal((await split(files.data.get(paths.summary)!))?.intact, true);
});

test('a note already at this revision or newer is skipped unless re-exporting', async () => {
  const files = new MemoryFiles();
  const path = 'loxovi/x.md';
  const v2 = '---\nloxovi_revision: 2\nloxovi_device: "iphone-aaaa"\n---\nB\n';
  await writeNote(files, path, v2, { myNotes });
  const before = files.data.get(path);
  assert.equal(await writeNote(files, path, '---\nloxovi_revision: 2\nloxovi_device: "mac-bbbb"\n---\nB\n', { myNotes }), 'skipped');
  assert.equal(await writeNote(files, path, '---\nloxovi_revision: 1\nloxovi_device: "mac-bbbb"\n---\nA\n', { myNotes }), 'skipped');
  assert.equal(files.data.get(path), before);
  assert.equal(await writeNote(files, path, '---\nloxovi_revision: 2\nloxovi_device: "mac-bbbb"\n---\nB\n', { myNotes, force: true }), 'updated');
  assert.match(files.data.get(path)!, /mac-bbbb/);
  // Intact notes written by another device are rewritten, not treated as user edits.
  assert.equal(await writeNote(files, path, '---\nloxovi_revision: 3\nloxovi_device: "iphone-aaaa"\n---\nC\n', { myNotes }), 'updated');
  assert.equal([...files.data.keys()].length, 1);
});

test('restamp re-signs an intact note and keeps it intact', async () => {
  const note = await wrap('---\nloxovi_revision: 2\nloxovi_device: "mac-aaaa"\n---\n- [ ] a\n', myNotes) + 'mine\n';
  const ticked = note.replace('- [ ] a', '- [x] a');
  const stamped = await restamp(ticked, 'iphone-bbbb', myNotes);
  assert.ok(stamped);
  assert.match(stamped!, /loxovi_device: "iphone-bbbb"/);
  assert.match(stamped!, /- \[x\] a/);
  assert.ok(stamped!.endsWith('mine\n'));
  assert.equal((await split(stamped!))?.intact, true);
  assert.equal(await restamp(note.replace('- [ ] a', '- [ ] edited'), 'iphone-bbbb', myNotes), null);
});

test('paths: account folder, UTC month, two files per recording', async () => {
  const paths = await notePaths(recording({ created_at: '2026-11-30T23:30:00Z' }), settings());
  assert.match(paths.summary, /^loxovi\/[a-f0-9]{16}\/2026-11\/rec_8f2c\.md$/);
  assert.equal(paths.transcript, paths.summary.replace(/\.md$/, '.transcript.md'));
  assert.equal(paths.transcriptBase, 'rec_8f2c.transcript');
});

test('no transcript note is written when the recording has no transcript', async () => {
  const files = new MemoryFiles();
  await writeRecording(files, recording({ transcript: '', transcript_segments: [] }), settings());
  assert.equal(files.data.size, 1);
  assert.doesNotMatch([...files.data.values()][0], /^transcript:/m);
});
