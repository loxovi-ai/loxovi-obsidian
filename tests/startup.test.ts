import { TestContext, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

// Starts the real plugin class with a stand-in for the obsidian module, to
// check what happens to a connection saved by an earlier version.
const NEW = 'https://api.loxovi.ai', OLD = 'https://api.claw-chip.com', CUSTOM = 'https://loxovi.example.com';
const TOKEN = 'cci_' + 'c'.repeat(64);

const bundled = build({ entryPoints: ['src/main.ts'], bundle: true, write: false, external: ['obsidian'], format: 'cjs', platform: 'node', target: 'es2022', logLevel: 'silent' });

const connection = { id: 'c1', user_id: 'user-1', name: 'Obsidian', mode: 'both', expires_at: '2099-01-01T00:00:00Z' };

type Request = { url: string; method: string; headers?: Record<string, string> };
async function start(t: TestContext, saved: Record<string, unknown> | null) {
  const requests: Request[] = [];
  const storage = new Map<string, unknown>([['loxovi-v1', saved]]);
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
      const json = request.url.endsWith('/me') ? connection : { changes: [], next_cursor: '42', has_more: false };
      return { status: 200, headers: {}, json, text: JSON.stringify(json), arrayBuffer: new ArrayBuffer(0) };
    },
  };
  const obsidian = new Proxy(known, { get: (target, key: string) => target[key] ??= class {} });
  const app = {
    loadLocalStorage: (key: string) => structuredClone(storage.get(key) ?? null),
    saveLocalStorage: (key: string, value: unknown) => void storage.set(key, structuredClone(value)),
    secretStorage: { getSecret: (id: string) => id === 'loxovi-secret' ? TOKEN : null, setSecret: () => assert.fail('the token is not touched') },
    vault: { on() {}, getMarkdownFiles: () => [], getAbstractFileByPath: () => null },
    metadataCache: { on() {}, getFileCache: () => null },
    workspace: { on() {}, onLayoutReady() {}, getLeavesOfType: () => [], getActiveViewOfType: () => null, iterateAllLeaves() {} },
  };
  const module = { exports: {} as { default: new (app: unknown, manifest: unknown) => { onload(): Promise<void>; onunload(): void; syncNow(): Promise<void>; settingsTab?: unknown } } };
  const require = createRequire(import.meta.url);
  new Function('module', 'exports', 'require', (await bundled).outputFiles[0].text)(module, module.exports, (id: string) => id === 'obsidian' ? obsidian : require(id));
  const plugin = new module.exports.default(app, { id: 'loxovi' });
  t.after(() => plugin.onunload()); // Also stops the retry timer when a test fails.
  await plugin.onload();
  plugin.settingsTab = undefined; // Not under test; it needs Obsidian's own settings classes.
  const config = () => storage.get('loxovi-v1') as Record<string, unknown>;
  return { plugin, requests, config };
}

const connected = (origin: string) => ({
  origin, folder: 'notes/loxovi', timezone: 'Asia/Shanghai', secretID: 'loxovi-secret',
  connection,
  state: { cursor: '42', lastSuccess: '2026-12-20T00:00:00.000Z', retry: [] as string[] },
  device: 'mac-3f9c', myDevices: ['mac-3f9c'], writer: true, writerSince: 5, seen: ['iphone-0a1b'], invalid: false, panelShown: true, askRange: false,
});

test('upgrade: only the address changes; connection, token, sync position and writer stay', async t => {
  const saved = connected(OLD);
  const { plugin, requests, config } = await start(t, saved);
  assert.deepEqual(config(), { ...saved, origin: NEW });

  await plugin.syncNow();
  assert.ok(requests.length > 0);
  for (const r of requests) {
    assert.equal(new URL(r.url).origin, NEW);
    assert.equal(r.headers?.Authorization, `Bearer ${TOKEN}`);
  }
  const changes = requests.find(r => r.url.includes('/changes'))!;
  assert.equal(new URL(changes.url).searchParams.get('cursor'), '42', 'continues where it stopped');
  assert.deepEqual({ ...config(), state: null }, { ...saved, origin: NEW, state: null });
  assert.equal((config().state as { cursor: string }).cursor, '42');
});

test('upgrade: a custom address is not touched', async t => {
  const saved = connected(CUSTOM);
  const { plugin, requests, config } = await start(t, saved);
  assert.deepEqual(config(), saved);
  await plugin.syncNow();
  assert.ok(requests.length > 0 && requests.every(r => new URL(r.url).origin === CUSTOM));
});

test('a new install uses the new address', async t => {
  const { config } = await start(t, null);
  assert.equal(config().origin, NEW);
});

test('upgrade: recordings waiting for a retry are kept', async t => {
  const saved = connected(OLD);
  saved.state.retry = ['rec_x'];
  const { config } = await start(t, saved);
  assert.deepEqual(config().state, saved.state);
});
