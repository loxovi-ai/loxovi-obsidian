import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PairAPI, PairSnapshot, PairStart, PairingSession, pairingQR } from '../src/pairing';
import { APIError, NetworkError } from '../src/sync';

const start: PairStart = { status: 'pending', client: 'Obsidian', mode: 'both', display_code: 'ABC123', expires_at: new Date(Date.now() + 300_000).toISOString(), device_secret: 'a'.repeat(64), scan_code: 'b'.repeat(64), interval: 3 };
test('QR contains only the scan capability, never the desktop secret', () => {
  const qr = new URL(pairingQR('https://api.claw-chip.com', start.scan_code));
  assert.equal(qr.protocol, 'loxovi:'); assert.equal(qr.searchParams.get('origin'), 'https://api.claw-chip.com');
  assert.equal(qr.searchParams.get('code'), start.scan_code); assert.ok(!qr.href.includes(start.device_secret));
});
test('closing while start is in flight cancels the late session', async () => {
  let resolve!: (value: PairStart) => void; const cancelled: string[] = [];
  const api: PairAPI = { start: () => new Promise(r => resolve = r), poll: async () => start, cancel: async s => { cancelled.push(s); } };
  const session = new PairingSession(api, () => assert.fail('closed UI updated'), error => { throw error; }, async () => assert.fail('closed UI connected'));
  const pending = session.start(); session.stop(); resolve(start); await pending;
  assert.deepEqual(cancelled, [start.device_secret]);
});
test('approval connects once and successful close does not revoke', async () => {
  let connections = 0; let cancellations = 0;
  const api: PairAPI = { start: async () => start, poll: async () => ({ ...start, status: 'approved', token: 'cci_' + 'c'.repeat(64) }), cancel: async () => { cancellations++; } };
  const session = new PairingSession(api, () => {}, error => { throw error; }, async (_, active) => { assert.equal(active(), true); connections++; });
  await session.start(); await session.poll(); await session.poll(); session.stop();
  assert.equal(connections, 1); assert.equal(cancellations, 0);
});
test('close during connection validation prevents account persistence', async () => {
  let finish!: () => void; let cancelled = false; let activeAfterClose = true;
  const api: PairAPI = { start: async () => start, poll: async () => ({ ...start, status: 'approved', token: 'cci_' + 'c'.repeat(64) }), cancel: async () => { cancelled = true; } };
  const session = new PairingSession(api, () => {}, error => { throw error; }, async (_, active) => {
    await new Promise<void>(resolve => finish = resolve); activeAfterClose = active();
  });
  await session.start(); const pending = session.poll(); await Promise.resolve(); session.stop(); finish(); await pending;
  assert.equal(activeAfterClose, false); assert.equal(cancelled, true);
});

const flush = () => new Promise(resolve => setImmediate(resolve));
const UNCONFIRMED: [string, () => Promise<void>][] = [
  ['503', async () => { throw new APIError(503); }],
  ['403 from a proxy', async () => { throw new APIError(403); }],
  ['offline', async () => { throw new NetworkError('x'); }],
  ['a sign-in page answering 200', async () => ({}) as unknown as void],
];
test('closing during validation: a cancel the server did not confirm is reported once, a confirmed one is not', async () => {
  for (const [name, cancel] of [...UNCONFIRMED, ['confirmed', async () => {}] as [string, () => Promise<void>]]) {
    let finish!: () => void, warnings = 0; const cancelled: string[] = [];
    const api: PairAPI = { start: async () => start, poll: async () => ({ ...start, status: 'approved', token: 'cci_' + 'c'.repeat(64) }), cancel: s => { cancelled.push(s); return cancel(); } };
    const session = new PairingSession(api, () => {}, error => { throw error; }, async (_, active) => {
      await new Promise<void>(resolve => finish = resolve); if (!active()) throw new Error('cancelled');
    }, () => { warnings++; });
    await session.start(); const pending = session.poll(); await flush(); session.stop(); session.stop(); finish(); await pending; await flush();
    assert.deepEqual(cancelled, [start.device_secret], name);
    assert.equal(warnings, name === 'confirmed' ? 0 : 1, name);
  }
});
test('an approval that arrives after closing never connects', async () => {
  let answer!: (value: PairSnapshot) => void; const cancelled: string[] = [];
  const api: PairAPI = { start: async () => start, poll: () => new Promise(r => answer = r), cancel: async s => { cancelled.push(s); } };
  const session = new PairingSession(api, () => {}, error => { throw error; }, async () => assert.fail('connected after closing'), () => assert.fail('confirmed'));
  await session.start(); const pending = session.poll(); session.stop();
  answer({ ...start, status: 'approved', token: 'cci_' + 'c'.repeat(64) }); await pending; await flush();
  assert.deepEqual(cancelled, [start.device_secret]);
});
test('an expired code is cancelled too: it may have been approved in its last seconds', async () => {
  for (const local of [true, false]) for (const confirmed of [true, false]) {
    let cancellations = 0, warnings = 0; const seen: string[] = [];
    const first = local ? { ...start, expires_at: new Date(Date.now() - 1).toISOString() } : start;
    const api: PairAPI = { start: async () => first, poll: async () => ({ ...start, status: 'expired' }), cancel: async () => { cancellations++; if (!confirmed) throw new APIError(503); } };
    const session = new PairingSession(api, s => seen.push(s.status), error => { throw error; }, async () => assert.fail('connected'), () => { warnings++; });
    await session.start(); await session.poll(); session.stop(); await flush();
    assert.deepEqual([seen.at(-1), cancellations, warnings], ['expired', 1, confirmed ? 0 : 1]);
  }
});
test('a code closed before it was shown is cancelled without a notice', async () => {
  let resolve!: (value: PairStart) => void;
  const api: PairAPI = { start: () => new Promise(r => resolve = r), poll: async () => start, cancel: async () => { throw new APIError(503); } };
  const session = new PairingSession(api, () => {}, error => { throw error; }, async () => {}, () => assert.fail('nobody could approve it'));
  const pending = session.start(); session.stop(); resolve(start); await pending; await flush();
});
