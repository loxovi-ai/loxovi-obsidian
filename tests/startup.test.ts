import { TestContext, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { Requester, connectWithEmail } from '../src/flow';
import { pairingQR } from '../src/pairing';
import { notePaths } from '../src/sync';
import { recording } from './helpers';

// Starts the real plugin class with a stand-in for the obsidian module, to
// check what happens to a connection saved by an earlier version.
const NEW = 'https://api.loxovi.ai', OLD = 'https://api.claw-chip.com', CUSTOM = 'https://loxovi.example.com';
const TOKEN = 'cci_' + 'c'.repeat(64);

const bundled = build({ entryPoints: ['src/main.ts'], bundle: true, write: false, external: ['obsidian'], format: 'cjs', platform: 'node', target: 'es2022', logLevel: 'silent' });

const connection = { id: 'c1', user_id: 'user-1', name: 'Obsidian', mode: 'both', expires_at: '2099-01-01T00:00:00Z' };

type Request = { url: string; method: string; headers?: Record<string, string> };
async function start(t: TestContext, saved: Record<string, unknown> | null, onRequest?: (request: Request) => Promise<void> | void) {
  const requests: Request[] = [];
  const storage = new Map<string, unknown>([['loxovi-v1', saved]]);
  let writes = 0;
  const el = { addClass() {}, setAttribute() {} };
  class Plugin {
    constructor(public app: unknown, public manifest: unknown) {}
    async loadData() { return { range: { preset: 'all', from: null, chosenAt: 1 }, noteLang: 'zh' }; }
    async saveData() {}
    addRibbonIcon() { return el; }
    registerView() {} addCommand() {} removeCommand() {} addSettingTab() {} registerEvent() {} registerInterval(id: number) { clearInterval(id); }
    registerDomEvent() {} registerMarkdownPostProcessor() {} register() {}
  }
  const known: Record<string, unknown> = {
    Plugin, Platform: { isMobile: true }, getLanguage: () => 'en', requireApiVersion: () => true,
    requestUrl: async (request: Request) => {
      requests.push(request);
      await onRequest?.(request);
      const json = request.url.endsWith('/me') ? connection : { changes: [], next_cursor: '42', has_more: false };
      return { status: 200, headers: {}, json, text: JSON.stringify(json), arrayBuffer: new ArrayBuffer(0) };
    },
  };
  const obsidian = new Proxy(known, { get: (target, key: string) => target[key] ??= class {} });
  const app = {
    loadLocalStorage: (key: string) => structuredClone(storage.get(key) ?? null),
    saveLocalStorage: (key: string, value: unknown) => { writes++; storage.set(key, structuredClone(value)); },
    secretStorage: { getSecret: (id: string) => id === 'loxovi-secret' ? TOKEN : null, setSecret: () => assert.fail('the token is not touched') },
    vault: { on() {}, getMarkdownFiles: () => [], getAbstractFileByPath: () => null },
    metadataCache: { on() {}, getFileCache: () => null },
    workspace: { on() {}, onLayoutReady() {}, getLeavesOfType: () => [], getActiveViewOfType: () => null, iterateAllLeaves() {} },
  };
  const module = { exports: {} as { default: new (app: unknown, manifest: unknown) => { onload(): Promise<void>; onunload(): void; syncNow(): Promise<void>; config: { origin: string }; connect(token: string, origin: string, active: () => boolean): Promise<void>; settingsTab?: unknown } } };
  const require = createRequire(import.meta.url);
  new Function('module', 'exports', 'require', (await bundled).outputFiles[0].text)(module, module.exports, (id: string) => id === 'obsidian' ? obsidian : require(id));
  const plugin = new module.exports.default(app, { id: 'loxovi' });
  t.after(() => plugin.onunload()); // Also stops the retry timer when a test fails.
  await plugin.onload();
  plugin.settingsTab = undefined; // Not under test; it needs Obsidian's own settings classes.
  const config = () => storage.get('loxovi-v1') as Record<string, unknown>;
  return { plugin, requests, config, storage, writes: () => writes };
}

const connected = (origin: string) => ({
  origin, folder: 'notes/loxovi', timezone: 'Asia/Shanghai', secretID: 'loxovi-secret',
  connection,
  state: { cursor: '42', lastSuccess: '2026-12-20T00:00:00.000Z', retry: [] as string[] },
  device: 'mac-3f9c', myDevices: ['mac-3f9c'], writer: true, writerSince: 5, seen: ['iphone-0a1b'], invalid: false, panelShown: true, askRange: false,
});

test('upgrade: requests use the new address; everything saved stays, and starting writes nothing', async t => {
  const saved = connected(OLD);
  const { plugin, requests, config, writes } = await start(t, saved);
  assert.deepEqual(config(), saved);
  assert.equal(writes(), 0);

  await plugin.syncNow();
  assert.ok(requests.length > 0);
  for (const r of requests) {
    assert.equal(new URL(r.url).origin, NEW);
    assert.equal(r.headers?.Authorization, `Bearer ${TOKEN}`);
  }
  const changes = requests.find(r => r.url.includes('/changes'))!;
  assert.equal(new URL(changes.url).searchParams.get('cursor'), '42', 'continues where it stopped');
  assert.deepEqual({ ...config(), state: null }, { ...saved, state: null });
  assert.equal((config().state as { cursor: string }).cursor, '42');
});

test('upgrade: a custom address is not touched', async t => {
  const saved = connected(CUSTOM);
  const { plugin, requests, config } = await start(t, saved);
  assert.deepEqual(config(), saved);
  await plugin.syncNow();
  assert.ok(requests.length > 0 && requests.every(r => new URL(r.url).origin === CUSTOM));
});

test('a new install connects to the new address and saves the previous one', async t => {
  const { plugin, config } = await start(t, null);
  assert.equal(plugin.config.origin, NEW);
  assert.equal(config().origin, OLD);
});

test('upgrade: recordings waiting for a retry are kept', async t => {
  const saved = connected(OLD);
  saved.state.retry = ['rec_x'];
  const { config } = await start(t, saved);
  assert.deepEqual(config().state, saved.state);
});

test('upgrade, back to 0.6.2, upgrade again: same saved address, folder and QR code', async t => {
  const qrOrigin = (origin: string) => new URL(pairingQR(origin, 'b'.repeat(64))).searchParams.get('origin');
  const summary = async (origin: string) => (await notePaths(recording(), { folder: 'loxovi', origin, userID: 'user-1' })).summary;
  const folder = await summary(OLD);
  let saved: Record<string, unknown> = connected(OLD);
  for (let round = 0; round < 2; round++) {
    const { plugin, config } = await start(t, saved);
    await plugin.syncNow();
    plugin.onunload();
    assert.equal(plugin.config.origin, NEW);
    assert.equal(await summary(plugin.config.origin), folder);
    assert.equal(qrOrigin(plugin.config.origin), OLD);
    // 0.6.2 uses the saved address as it is, for the folder, the QR code and requests, and saves it back.
    assert.equal(config().origin, OLD);
    saved = config();
  }
});

test('email sign-in cancelled at any point: the new connection is revoked, the current one stays', async t => {
  const fresh = 'cci_' + 'd'.repeat(64);
  for (const stage of ['login', 'create', 'check', 'stopping the sync']) {
    let active = true, release = () => {};
    const saved = { ...connected(OLD), job: { key: 'j', kind: 'first', from: null, queued: true, next: 0, total: 1, written: 0, failed: [], paused: true } };
    const { plugin, storage } = await start(t, saved, async request => {
      const isFresh = request.headers?.Authorization === `Bearer ${fresh}`;
      if (stage === 'check' && isFresh) active = false;
      if (stage === 'stopping the sync') {
        // The running sync waits for its answer; the dialog is closed while connect() waits for that sync.
        if (request.url.includes('/changes') && active) await new Promise<void>(resolve => { release = resolve; });
        if (isFresh) setTimeout(() => { active = false; release(); }, 20);
      }
    });
    storage.set('loxovi-queue-v1', [{ id: 'rec_x', created: 1 }]);
    const before = structuredClone([...storage]);
    if (stage === 'stopping the sync') { void plugin.syncNow(); await new Promise(resolve => setTimeout(resolve, 20)); }

    const calls: string[] = [];
    const server = (async (path: string, token: string, method: string) => {
      calls.push(`${method} ${path}${token === fresh ? ' (new)' : ''}`);
      if (path === '/api/auth/email/login') { if (stage === 'login') active = false; return { token: 'app-jwt' }; }
      if (path === '/api/user/integrations') { if (stage === 'create') active = false; return { token: fresh }; }
      return undefined;
    }) as Requester;
    await assert.rejects(connectWithEmail(server, 'a@b.c', '123456', 'Obsidian', token => plugin.connect(token, NEW, () => active), { active: () => active }), /cancelled/, stage);

    assert.equal(calls.filter(c => c === 'POST /api/auth/logout').length, 1, stage);
    assert.deepEqual(calls.slice(1).filter(c => c !== 'POST /api/auth/logout'), stage === 'login' ? [] : ['POST /api/user/integrations', 'DELETE /api/integrations/v1/connection (new)'], stage);
    // The sync that was already running may still finish, which only updates its time.
    const after = structuredClone([...storage]) as [string, { state?: { lastSuccess?: string } }][];
    after[0][1].state!.lastSuccess = saved.state.lastSuccess;
    assert.deepEqual(after, before, stage);
    plugin.onunload();
  }
});
