import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Stamp, decideOnConnect, detectTakeover, deviceName, devicesIn, latestOtherWriter, newDeviceId } from '../src/writer';
import { frontmatterValue, restamp } from '../src/notes';
import { SyncEngine, notePaths } from '../src/sync';
import { MemoryFiles, recording, settings } from './helpers';

const DAY = 86_400_000;

test('device IDs: platform + random; only the platform is ever shown', () => {
  const id = newDeviceId('mac', b => b.fill(0x3f));
  assert.equal(id, 'mac-3f3f');
  assert.equal(deviceName(id), 'Mac');
  assert.equal(deviceName('iphone-0a1b'), 'iPhone');
  assert.equal(deviceName('weird'), undefined);
});

test('connecting: writer unless another device wrote in the last 7 days', () => {
  const now = 100 * DAY;
  const note = (device: string, age: number): Stamp => ({ id: 'r', kind: 'summary', device, revision: 1, mtime: now - age });
  assert.deepEqual(decideOnConnect([], ['iphone-1'], now), { writer: true });
  assert.deepEqual(decideOnConnect([note('iphone-1', DAY)], ['iphone-1'], now), { writer: true });
  assert.deepEqual(decideOnConnect([note('mac-1', 8 * DAY)], ['iphone-1'], now), { writer: true });
  assert.deepEqual(decideOnConnect([note('mac-1', 2 * DAY), note('mac-2', DAY)], ['iphone-1'], now), { writer: false, other: 'mac-2' });
  assert.equal(latestOtherWriter([note('mac-1', 2 * DAY), note('iphone-1', 0)], ['iphone-1']), 'mac-1');
});

/**
 * Simulates one vault shared by two devices (Obsidian Sync copies files
 * instantly here). Each device runs the same rules as LoxoviPlugin.run().
 */
class Device {
  writer = false; writerSince = 0; seen: string[] = []; mine: string[] = []; device = '';
  noticed?: string;
  constructor(public platform: 'mac' | 'iphone', private vault: Vault, private seq: () => number) {}
  becomeWriter(now: number) {
    this.device = `${this.platform}-${(this.mine.length + 1).toString(16).padStart(4, '0')}`;
    this.mine.push(this.device);
    this.writer = true; this.writerSince = now; this.seen = devicesIn(this.vault.stamps(), this.mine);
  }
  async takeOver(now: number) {
    this.becomeWriter(now);
    // Claim: re-sign the newest note written by someone else.
    const other = this.vault.stamps().filter(s => !this.mine.includes(s.device)).sort((a, b) => b.mtime - a.mtime)[0];
    if (other) {
      const path = this.vault.pathOf(other);
      const after = await restamp(this.vault.files.data.get(path)!, this.device, '我的笔记');
      if (after) this.vault.write(path, after, now);
    }
  }
  /** One sync cycle: yield if someone took over, otherwise write what the server has. */
  async sync(now: number, server: ReturnType<typeof recording>[], seesVault = true) {
    if (!this.writer) return;
    const other = !seesVault ? undefined : detectTakeover(this.vault.stamps(), this.mine, this.seen, this.writerSince);
    if (other) { this.writer = false; this.noticed = deviceName(other); return; }
    await this.write(now, server);
  }
  private async write(now: number, server: ReturnType<typeof recording>[]) {
    const engine = new SyncEngine({
      changes: async cursor => {
        const changes = server.map((r, i) => ({ cursor: String(i + 1), recording_id: r.id, revision: r.revision, kind: 'upsert' as const })).filter(c => BigInt(c.cursor) > BigInt(cursor));
        return { changes, next_cursor: changes.at(-1)?.cursor ?? cursor, has_more: false };
      },
      content: async id => server.find(r => r.id === id) ?? null,
    }, this.vault.writer(now), settings({ device: this.device }), { cursor: '0' }, async () => {});
    await engine.sync();
    void this.seq;
  }
}

class Vault {
  files = new MemoryFiles();
  mtimes = new Map<string, number>();
  write(path: string, body: string, now: number) { this.files.data.set(path, body); this.mtimes.set(path, now); }
  writer(now: number) {
    return { read: (p: string) => this.files.read(p),
      create: async (p: string, b: string) => { await this.files.create(p, b); this.mtimes.set(p, now); },
      replace: async (p: string, a: string, b: string) => { await this.files.replace(p, a, b); this.mtimes.set(p, now); } };
  }
  stamps(): Stamp[] {
    return [...this.files.data.entries()].filter(([p]) => !p.includes('/_conflicts/')).map(([path, body]) => ({
      id: frontmatterValue(body, 'loxovi_id')!, kind: frontmatterValue(body, 'loxovi_kind')!, device: frontmatterValue(body, 'loxovi_device')!,
      revision: Number(frontmatterValue(body, 'loxovi_revision')), mtime: this.mtimes.get(path)!,
    }));
  }
  pathOf(s: Stamp) { return [...this.files.data.keys()].find(p => { const b = this.files.data.get(p)!; return frontmatterValue(b, 'loxovi_id') === s.id && frontmatterValue(b, 'loxovi_kind') === s.kind; })!; }
}

test('two devices alternate as writer without double writes, ping-pong or conflict copies', async () => {
  const vault = new Vault();
  let t = 1_000;
  const seq = () => ++t;
  const mac = new Device('mac', vault, seq), phone = new Device('iphone', vault, seq);
  const r1 = recording({ id: 'r1' }), r2 = recording({ id: 'r2', created_at: '2026-12-19T02:00:00Z' });
  const r3 = recording({ id: 'r3', created_at: '2026-12-20T02:00:00Z' }), r1b = recording({ id: 'r1', revision: '9', title: '改名' });

  // Mac connects first in an empty vault → writer. Phone connects later → read-only.
  mac.becomeWriter(seq());
  await mac.sync(seq(), [r1]);
  assert.equal(decideOnConnect(vault.stamps(), phone.mine, t).writer, false);
  await phone.sync(seq(), [r1]); // read-only: does nothing
  assert.equal(vault.files.data.size, 2);

  // Phone takes over in settings. The claim hasn't reached the Mac yet, so the
  // Mac writes r2 once more; that late write must not look like a counter-takeover.
  await phone.takeOver(seq());
  await mac.sync(seq(), [r1, r2], false);
  assert.match(vault.files.data.get((await notePaths(r2, settings())).summary)!, /loxovi_device: "mac-/);
  await phone.sync(seq(), [r1, r2]);
  assert.equal(phone.writer, true, 'the Mac’s late write is ignored');
  await mac.sync(seq(), [r1, r2]);
  assert.equal(mac.writer, false, 'Mac yields once it sees the phone’s claim');
  assert.equal(mac.noticed, 'iPhone');
  // r2 at the same revision was already written by the Mac: the phone skipped it.
  const r2b = recording({ id: 'r2', created_at: '2026-12-19T02:00:00Z', revision: '8' });
  await phone.sync(seq(), [r1, r2b]);
  assert.equal(phone.writer, true, 'phone stays the writer');
  const paths2 = await notePaths(r2, settings());
  assert.match(vault.files.data.get(paths2.summary)!, /loxovi_device: "iphone-/);

  // Mac takes it back later; the phone yields; new content is written once.
  await mac.takeOver(seq());
  await phone.sync(seq(), [r1b, r2b, r3]);
  assert.equal(phone.writer, false);
  assert.equal(phone.noticed, 'Mac');
  await mac.sync(seq(), [r1b, r2b, r3]);
  assert.equal(mac.writer, true);
  const p1 = await notePaths(r1b, settings());
  assert.match(vault.files.data.get(p1.summary)!, /^# 改名$/m);
  // Two notes per recording, no conflict copies, every note intact.
  assert.equal(vault.files.data.size, 6);
  assert.equal([...vault.files.data.keys()].filter(k => k.includes('_conflicts')).length, 0);
});

test('editing your notes or ticking tasks never looks like a take-over', () => {
  const stamps: Stamp[] = [{ id: 'a', kind: 'summary', device: 'iphone-0001', revision: 3, mtime: 500 }];
  // The phone was writing when the Mac took over at t=100; the user edits that note at t=500.
  assert.equal(detectTakeover(stamps, ['mac-0001'], ['iphone-0001'], 100), undefined);
  // A brand-new signature after the Mac became writer is a take-over.
  assert.equal(detectTakeover([...stamps, { id: 'b', kind: 'summary', device: 'iphone-0002', revision: 1, mtime: 600 }], ['mac-0001'], ['iphone-0001'], 100), 'iphone-0002');
  // Old signatures from before writerSince are ignored even if unseen.
  assert.equal(detectTakeover([{ id: 'c', kind: 'summary', device: 'ipad-0009', revision: 1, mtime: 50 }], ['mac-0001'], [], 100), undefined);
});
