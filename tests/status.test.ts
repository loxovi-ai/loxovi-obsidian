import { test } from 'node:test';
import assert from 'node:assert/strict';
import { StatusBarInput, statusBarKey } from '../src/status';
import { setLang, t } from '../src/i18n';

const base: StatusBarInput = { connected: true, paused: false, writer: true, askRange: false, phase: 'idle' };

test('status bar: connected but the sync range not chosen yet never says “Synced”', () => {
  const key = statusBarKey({ ...base, askRange: true });
  assert.notEqual(key, 'status.bar.synced');
  // Same words as the panel status line.
  assert.equal(key, 'panel.status.connectedNotSyncing');
  setLang('zh'); assert.equal(`loxovi · ${t(key)}`, 'loxovi · 已连接 · 还没开始同步');
  setLang('en'); assert.equal(`loxovi · ${t(key)}`, 'loxovi · Connected · not syncing yet');
});

test('status bar: the other states are unchanged', () => {
  assert.equal(statusBarKey({ ...base, connected: false, askRange: true }), 'status.bar.notConnected');
  assert.equal(statusBarKey({ ...base, paused: true, askRange: true }), 'status.bar.paused');
  assert.equal(statusBarKey({ ...base, phase: 'paused' }), 'status.bar.paused');
  assert.equal(statusBarKey({ ...base, writer: false }), 'status.bar.readOnly');
  assert.equal(statusBarKey({ ...base, phase: 'syncing' }), 'status.bar.syncing');
  assert.equal(statusBarKey({ ...base, phase: 'offline' }), 'status.bar.offline');
  assert.equal(statusBarKey(base), 'status.bar.synced');
});
