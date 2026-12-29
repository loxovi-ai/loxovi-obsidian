import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DEFAULT_ORIGIN, requestOrigin } from '../src/origin';
import { frontmatterValue, split } from '../src/notes';
import { pairingQR } from '../src/pairing';
import { notePaths, writeRecording } from '../src/sync';
import { MemoryFiles, recording, settings } from './helpers';

const NEW = 'https://api.loxovi.ai', OLD = 'https://api.claw-chip.com', CUSTOM = 'https://loxovi.example.com';
const before = settings({ origin: OLD }), after = settings({ origin: NEW });
const originOf = (files: MemoryFiles, path: string) => frontmatterValue(files.data.get(path)!, 'loxovi_origin');

test('requests go to the new address; custom addresses are kept', () => {
  assert.equal(DEFAULT_ORIGIN, NEW);
  assert.equal(requestOrigin(OLD), NEW);
  assert.equal(requestOrigin(NEW), NEW);
  for (const other of [CUSTOM, 'http://localhost:8080', 'https://api.claw-chip.com:8443']) assert.equal(requestOrigin(other), other);
});

test('the previous address appears in one source file only', () => {
  const files = readdirSync('src').filter(f => /claw-?chip/i.test(readFileSync(`src/${f}`, 'utf8')));
  assert.deepEqual(files, ['origin.ts']);
});

test('old and new address give the same, unchanged account folder', async () => {
  const paths = await notePaths(recording(), after);
  assert.deepEqual(paths, await notePaths(recording(), before));
  // Computed independently: sha256("https://api.claw-chip.com\nuser-1"), first 16 characters.
  assert.equal(paths.summary, 'loxovi/e9df35ba3fcfb547/2026-12/rec_8f2c.md');
  assert.notEqual((await notePaths(recording(), settings({ origin: CUSTOM }))).summary, paths.summary);
});

test('the QR code still carries the address the app accepts', () => {
  const origin = (value: string) => new URL(pairingQR(value, 'b'.repeat(64))).searchParams.get('origin');
  assert.equal(origin(NEW), OLD);
  assert.equal(origin(CUSTOM), CUSTOM);
});

test('new notes get the new address and keep it', async () => {
  const files = new MemoryFiles(), p = await notePaths(recording(), after);
  await writeRecording(files, recording(), after);
  await writeRecording(files, recording({ revision: '8', title: '改名' }), after);
  assert.equal(files.data.size, 2);
  for (const path of [p.summary, p.transcript]) assert.equal(originOf(files, path), NEW);
});

test('existing notes: re-export changes nothing, updates keep the old address, ticks and own notes', async () => {
  const files = new MemoryFiles(), p = await notePaths(recording(), before);
  await writeRecording(files, recording(), before);
  const original = new Map(files.data);
  assert.equal(await writeRecording(files, recording(), after, true), 0);
  assert.deepEqual(files.data, original);

  files.data.set(p.summary, files.data.get(p.summary)!.replace('- [ ] 整理', '- [x] 整理') + '自己写的');
  assert.equal(await writeRecording(files, recording({ revision: '8', title: '改名' }), after), 0);
  const note = files.data.get(p.summary)!;
  assert.equal(files.data.size, 2);
  assert.equal(originOf(files, p.summary), OLD);
  assert.equal(originOf(files, p.transcript), OLD);
  assert.ok(note.includes('# 改名') && note.includes('- [x] 整理') && note.endsWith('自己写的'));
  assert.equal((await split(note))!.intact, true);
});

test('edited notes: re-exporting after the address change adds no second conflict copy', async () => {
  for (const edit of [
    (s: string) => s.replace('只做双笔记', '只做双笔记（改）'),
    (s: string) => s.replace(/^loxovi_origin: .*\n/m, ''),
    (s: string) => s.replace(/<!-- loxovi:.* -->\n/g, ''),
  ]) {
    const files = new MemoryFiles(), p = await notePaths(recording(), before);
    await writeRecording(files, recording(), before);
    files.data.set(p.summary, edit(files.data.get(p.summary)!));
    await writeRecording(files, recording(), before, true);
    const original = new Map(files.data);
    assert.equal(files.data.size, 3);
    assert.equal(await writeRecording(files, recording(), after, true), 0);
    assert.deepEqual(files.data, original);
  }
});
