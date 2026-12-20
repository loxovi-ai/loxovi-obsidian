import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Job, newJob, runJob } from '../src/history';
import { buildQueue, Listed } from '../src/range';
import { APIError, Change, NetworkError, SyncEngine, fastForward, freshState } from '../src/sync';
import { frontmatterValue } from '../src/notes';
import { MemoryFiles, recording, settings } from './helpers';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-19T02:00:00Z');

/** A fake account: recordings with several feed entries each, like the real change log. */
function account(n: number, editsPerRecording = 5) {
  const recs = Array.from({ length: n }, (_, i) => recording({ id: `rec_${String(i).padStart(4, '0')}`, title: `R${i}`,
    created_at: new Date(NOW - i * DAY / 2).toISOString(), revision: String(editsPerRecording) }));
  const feed: Change[] = [];
  for (let e = 0; e < editsPerRecording; e++) for (const r of recs) feed.push({ cursor: '', recording_id: r.id, revision: String(e + 1), kind: 'upsert' });
  feed.forEach((c, i) => { c.cursor = String(i + 1); });
  const fetched: string[] = [];
  let offline = false;
  const api = {
    changes: async (cursor: string, limit = 100) => {
      const rest = feed.filter(c => BigInt(c.cursor) > BigInt(cursor));
      const changes = rest.slice(0, limit);
      return { changes, next_cursor: changes.at(-1)?.cursor ?? cursor, has_more: rest.length > limit };
    },
    content: async (id: string) => {
      if (offline) throw new NetworkError('offline');
      fetched.push(id);
      return recs.find(r => r.id === id) ?? null;
    },
  };
  const list: Listed[] = recs.map(r => ({ id: r.id, created: Date.parse(r.created_at), ready: true, revision: Number(r.revision) }));
  return { recs, feed, api, list, fetched, setOffline: (v: boolean) => { offline = v; }, add: (c: Omit<Change, 'cursor'>) => feed.push({ ...c, cursor: String(feed.length + 1) }) };
}

const noteIds = (files: MemoryFiles) => [...files.data.keys()].filter(p => p.endsWith('.md') && !p.endsWith('.transcript.md')).map(p => frontmatterValue(files.data.get(p)!, 'loxovi_id'));

test('old behaviour fixed: the change feed downloads each recording once per page, not once per edit', async () => {
  const a = account(10, 6);
  const engine = new SyncEngine(a.api, new MemoryFiles(), settings(), freshState(), async () => {});
  await engine.sync();
  // 60 feed entries in one page of 100 → 10 downloads (was 60).
  assert.equal(a.fetched.length, 10);
});

test('list-driven first sync: jump to the feed end, then download each in-range recording once, newest first', async () => {
  const a = account(40, 5); // 200 feed entries
  const head = await fastForward(a.api, '0');
  assert.equal(head, '200');
  assert.equal(a.fetched.length, 0, 'fast-forward downloads nothing');
  const from = NOW - 10 * DAY; // the newest ~21 recordings
  const queue = buildQueue(a.list, from, () => undefined);
  const files = new MemoryFiles();
  const saved: Job[] = [];
  const result = await runJob(a.api, files, settings(), { ...newJob('first', from), queued: true, total: queue.length }, queue, { persist: j => { saved.push(j); }, stop: () => false });
  assert.ok(result.finished);
  assert.equal(a.fetched.length, queue.length);
  assert.equal(new Set(a.fetched).size, a.fetched.length, 'each recording once');
  assert.deepEqual(a.fetched, [...a.fetched].sort(), 'newest first (ids are numbered newest first)');
  assert.equal(result.job.written, queue.length);
  assert.equal(result.job.reached, queue.at(-1)!.created);
  assert.equal(saved.length, queue.length, 'progress is saved after every recording');
  // Later incremental syncs start at the head: nothing old is downloaded again.
  a.fetched.length = 0;
  const engine = new SyncEngine(a.api, files, settings(), { cursor: head }, async () => {}, {}, { from });
  await engine.sync();
  assert.equal(a.fetched.length, 0);
});

test('incremental sync skips recordings before the range start: neither created nor updated', async () => {
  const a = account(6, 1);
  const from = NOW - 1.2 * DAY; // rec_0000..rec_0002 are in range
  const files = new MemoryFiles();
  const known = new Map(a.list.map(r => [r.id, r.created]));
  // Without the list (unknown times) the recording is downloaded and then not written.
  await new SyncEngine(a.api, files, settings(), freshState(), async () => {}, {}, { from }).sync();
  assert.deepEqual(noteIds(files).sort(), ['rec_0000', 'rec_0001', 'rec_0002']);
  assert.equal(a.fetched.length, 6);
  // With the list, an edit of an old recording isn't even downloaded.
  a.fetched.length = 0;
  a.add({ recording_id: 'rec_0005', revision: '2', kind: 'upsert' });
  a.add({ recording_id: 'rec_0001', revision: '2', kind: 'upsert' });
  await new SyncEngine(a.api, files, settings(), { cursor: '6' }, async () => {}, {}, { from, known }).sync();
  assert.deepEqual(a.fetched, ['rec_0001']);
  assert.deepEqual(noteIds(files).sort(), ['rec_0000', 'rec_0001', 'rec_0002']);
});

test('adding older recordings downloads only what the vault is missing', async () => {
  const a = account(30, 2);
  const files = new MemoryFiles();
  const first = buildQueue(a.list, NOW - 5 * DAY, () => undefined);
  await runJob(a.api, files, settings(), { ...newJob('first', NOW - 5 * DAY), queued: true, total: first.length }, first, { persist: () => {}, stop: () => false });
  const synced = new Set(noteIds(files));
  a.fetched.length = 0;
  const have = (id: string) => synced.has(id) ? 2 : undefined;
  const add = buildQueue(a.list, NOW - 12 * DAY, have);
  assert.equal(add.length, buildQueue(a.list, NOW - 12 * DAY, () => undefined).length - first.length);
  await runJob(a.api, files, settings(), { ...newJob('add', NOW - 12 * DAY, NOW - 5 * DAY), queued: true, total: add.length }, add, { persist: () => {}, stop: () => false });
  assert.ok(a.fetched.every(id => !synced.has(id)), 'nothing downloaded twice');
  assert.equal(noteIds(files).length, first.length + add.length);
});

test('pause and resume: progress is saved per recording and the job continues where it stopped', async () => {
  const a = account(12, 1);
  const queue = buildQueue(a.list, null, () => undefined);
  const files = new MemoryFiles();
  let stored: Job = { ...newJob('first', null), queued: true, total: queue.length };
  let pauseAfter = 5;
  const hooks = { persist: (j: Job) => { stored = j; }, stop: () => stored.next >= pauseAfter };
  let r = await runJob(a.api, files, settings(), stored, queue, hooks);
  assert.equal(r.finished, false);
  assert.equal(stored.next, 5);
  // "Restart Obsidian": continue from the stored job and queue.
  pauseAfter = Infinity;
  r = await runJob(a.api, files, settings(), JSON.parse(JSON.stringify(stored)), queue, hooks);
  assert.ok(r.finished);
  assert.equal(r.job.next, 12);
  assert.equal(new Set(a.fetched).size, 12);
  assert.equal(a.fetched.length, 12, 'nothing downloaded twice across the restart');
});

test('network errors stop the job without losing progress; other failures are skipped and reported', async () => {
  const a = account(6, 1);
  const queue = buildQueue(a.list, null, () => undefined);
  let stored: Job = { ...newJob('first', null), queued: true, total: queue.length };
  const files = new MemoryFiles();
  const api = { content: async (id: string) => {
    if (id === 'rec_0002') throw new Error('Unsupported recording response.');
    if (id === 'rec_0004' && stored.next === 4 && !stored.failed.includes('x')) { stored = { ...stored, failed: [...stored.failed] }; throw new NetworkError('offline'); }
    return a.api.content(id);
  } };
  await assert.rejects(runJob(api, files, settings(), stored, queue, { persist: j => { stored = j; }, stop: () => false }), NetworkError);
  assert.equal(stored.next, 4);
  assert.deepEqual(stored.failed, ['rec_0002']);
  const api2 = { content: async (id: string) => id === 'rec_0002' ? Promise.reject(new APIError(404)) : a.api.content(id) };
  const r = await runJob(api2, files, settings(), stored, queue, { persist: j => { stored = j; }, stop: () => false });
  assert.ok(r.finished);
  assert.deepEqual(r.job.failed, ['rec_0002']);
  assert.equal(r.job.written, 5);
});

test('failed history downloads are retried by the next incremental sync', async () => {
  const a = account(3, 1);
  const files = new MemoryFiles();
  const states: unknown[] = [];
  const engine = new SyncEngine(a.api, files, settings(), { cursor: '3', retry: ['rec_0001'] }, async s => { states.push(s); }, {}, { from: null });
  await engine.sync();
  assert.deepEqual(a.fetched, ['rec_0001']);
  assert.deepEqual(engine.state.retry, []);
  assert.deepEqual(noteIds(files), ['rec_0001']);
});

test('re-export rewrites only recordings in the range, each once', async () => {
  const a = account(8, 3);
  const files = new MemoryFiles();
  const from = NOW - 2 * DAY;
  const queue = buildQueue(a.list, from, () => 3, true);
  assert.equal(queue.length, 5);
  await runJob(a.api, files, settings(), { ...newJob('reexport', from), queued: true, total: queue.length }, queue, { persist: () => {}, stop: () => false });
  assert.equal(a.fetched.length, 5);
});
