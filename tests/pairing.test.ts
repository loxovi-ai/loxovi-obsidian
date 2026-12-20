import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PairAPI, PairStart, PairingSession, pairingQR } from '../src/pairing';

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
