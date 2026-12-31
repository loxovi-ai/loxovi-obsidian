import { TestContext, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

// The real plugin class with a stand-in for Obsidian and a scripted server:
// what a late or unexplained answer may do to the connection on this device.
const OLD = 'https://api.claw-chip.com', NEW = 'https://api.loxovi.ai';
const TOKEN = 'cci_' + 'c'.repeat(64), FRESH = 'cci_' + 'd'.repeat(64), OTHER = 'cci_' + 'e'.repeat(64);
const GONE = { status: 401, body: '{"error":"invalid, expired or revoked integration token"}' };
const SCOPE = { status: 403, body: '{"error":"connection does not allow this content mode"}' };
type Answer = { status: number; body?: string };
type Request = { url: string; method: string; headers?: Record<string, string> };
type Plugin = {
  onload(): Promise<void>; onunload(): void; syncNow(manual?: boolean): Promise<void>; disconnect(): Promise<void>;
  connect(token: string, origin: string, active?: () => boolean): Promise<void>; startRange(range: unknown, count?: number): Promise<void>;
  recreate(id: string): Promise<unknown>; reexport(): Promise<void>; setWriter(on: boolean): Promise<void>; signInUnconfirmed(): void; openRange(mode: 'change'): void;
  config: { origin: string; invalid: boolean; secretID: string; state: { cursor: string } }; phase: { kind: string; retryAt?: number }; settingsTab?: unknown;
};

const bundled = build({ entryPoints: ['src/main.ts'], bundle: true, write: false, external: ['obsidian'], format: 'cjs', platform: 'node', target: 'es2022', logLevel: 'silent' });
const flush = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)); };
const connection = (id: string) => ({ id, user_id: 'user-1', name: 'Obsidian', mode: 'both', expires_at: '2099-01-01T00:00:00Z' });
const job = { key: 'j', kind: 'first', from: null, queued: true, next: 0, total: 1, written: 0, failed: [], paused: true };
const queue = [{ id: 'rec_x', created: 1 }];
const saved = (changes: Record<string, unknown> = {}) => ({
  origin: OLD, folder: 'loxovi', timezone: 'Asia/Shanghai', secretID: 'loxovi-secret', connection: connection('c1'),
  state: { cursor: '42', lastSuccess: '2026-12-20T00:00:00.000Z', retry: [] }, device: 'mac-3f9c', myDevices: ['mac-3f9c'],
  writer: true, writerSince: 5, seen: [], invalid: false, panelShown: true, askRange: false, ...changes,
});

async function start(t: TestContext, config: Record<string, unknown>, answer: (request: Request, token: string) => Promise<Answer | void> | Answer | void,
  after?: { storage: Map<string, unknown>; secrets: Map<string, string> }, jobQueue: unknown = queue, reading?: Promise<void>) {
  t.mock.method(console, 'error', () => {});
  // The notice with a "Reconnect" button: keeps the button's own click handler.
  type Click = (event: { stopPropagation(): void }) => void;
  class Fragment { click?: Click; appendText() {} createEl() { return { addEventListener: (_: string, click: Click) => { this.click = click; } }; } }
  (globalThis as { createFragment?: unknown }).createFragment = (fill: (f: Fragment) => void) => { const f = new Fragment(); fill(f); return f; };
  const requests: string[] = [], notices: string[] = [], shown = new Set<Notice>(), modals: Modal[] = [], files = new Map<string, string>();
  // `after`: a new copy of the plugin on the same device storage.
  const storage = after?.storage ?? new Map<string, unknown>([['loxovi-v1', config], ['loxovi-queue-v1', jobQueue]]), secrets = after?.secrets ?? new Map([['loxovi-secret', TOKEN]]);
  let saves = 0, registered = 0, onFolder = () => {};
  const el = { addClass() {}, setAttribute() {} };
  class Base {
    constructor(public app: unknown, public manifest: unknown) {}
    async loadData() { await reading; return { range: { preset: 'all', from: null, chosenAt: 1 }, noteLang: 'zh' }; }
    async saveData() { saves++; }
    addRibbonIcon() { registered++; return el; }
    registerView() { registered++; } addCommand() { registered++; } removeCommand() {} addSettingTab() { registered++; } registerEvent() { registered++; } registerInterval(id: number) { registered++; clearInterval(id); }
    registerDomEvent() {} registerMarkdownPostProcessor() {} register() {}
  }
  class Modal {
    contentEl = { empty() {} };
    open() { modals.push(this); }
    close() { modals.splice(modals.indexOf(this), 1); this.onClose(); }
    onClose() {}
  }
  class Notice {
    constructor(private content: string | Fragment) { notices.push(typeof content === 'string' ? content : 'invalid'); shown.add(this); }
    hide() { shown.delete(this); }
    /** Clicks the button; like in Obsidian, a click that reaches the notice closes it. */
    press() { let stopped = false; (this.content as Fragment).click!({ stopPropagation: () => { stopped = true; } }); if (!stopped) this.hide(); }
  }
  const known: Record<string, unknown> = {
    Plugin: Base, Modal, Notice, Platform: { isMobile: true }, getLanguage: () => 'en', requireApiVersion: () => true,
    requestUrl: async (request: Request) => {
      const token = (request.headers?.Authorization ?? '').slice(7), url = new URL(request.url);
      requests.push(`${request.method} ${url.pathname.replace('/api/integrations/v1', '')}${url.search}${token === FRESH ? ' (new)' : ''}`);
      const scripted = await answer(request, token);
      const body = scripted ? scripted.body ?? '' : request.method === 'DELETE' ? '' : url.pathname.endsWith('/me') ? JSON.stringify(connection(token === FRESH ? 'c2' : 'c1'))
        : url.pathname.endsWith('/recordings') ? '{"recordings":[],"next_cursor":""}'
        : url.pathname.includes('/recordings/') ? JSON.stringify({ id: 'rec_1', title: 'T', created_at: '2026-12-18T02:15:00Z', revision: '7', ready: true, mode: 'both', duration_seconds: 5, summary: 'S', transcript: '' })
        : url.searchParams.get('cursor') === '0' ? '{"changes":[{"cursor":"42","recording_id":"rec_0","revision":"1","kind":"upsert"}],"next_cursor":"42","has_more":false}'
        : '{"changes":[],"next_cursor":"42","has_more":false}';
      return { status: scripted ? scripted.status : request.method === 'DELETE' ? 204 : 200, text: body, get json() { return body ? JSON.parse(body) as unknown : undefined; } };
    },
  };
  const obsidian = new Proxy(known, { get: (target, key: string) => target[key] ??= class {} });
  const app = {
    loadLocalStorage: (key: string) => structuredClone(storage.get(key) ?? null),
    saveLocalStorage: (key: string, value: unknown) => { storage.set(key, structuredClone(value)); },
    secretStorage: { getSecret: (id: string) => secrets.get(id) ?? null, setSecret: (id: string, value: string) => { secrets.set(id, value); } },
    vault: { on() {}, getMarkdownFiles: () => [], getAbstractFileByPath: () => null, createFolder: async () => { onFolder(); }, create: async (path: string, body: string) => { files.set(path, body); } },
    metadataCache: { on() {}, getFileCache: () => null },
    workspace: { on() {}, onLayoutReady() {}, getLeavesOfType: () => [], getActiveViewOfType: () => null, iterateAllLeaves() {} },
  };
  const module = { exports: {} as { default: new (app: unknown, manifest: unknown) => Plugin } };
  const require = createRequire(import.meta.url);
  new Function('module', 'exports', 'require', (await bundled).outputFiles[0].text)(module, module.exports, (id: string) => id === 'obsidian' ? obsidian : require(id));
  const plugin = new module.exports.default(app, { id: 'loxovi' });
  t.after(() => plugin.onunload());
  // `reading`: the first read of data.json takes this long; the caller gets the plugin meanwhile.
  const loading = plugin.onload();
  if (!reading) await loading;
  plugin.settingsTab = undefined;
  const state = () => structuredClone({ storage: [...storage], secrets: [...secrets] });
  return { plugin, requests, notices, shown, modals, files, storage, secrets, state, saves: () => saves, registered: () => registered, loading, onFolder: (f: () => void) => { onFolder = f; }, config: () => storage.get('loxovi-v1') as ReturnType<typeof saved>, queue: () => storage.get('loxovi-queue-v1') };
}

const LATE: [string, Answer | 'offline', number][] = [
  ['confirmed', { status: 204 }, 0], ['already gone', GONE, 0], ['503', { status: 503 }, 1],
  ['200 with JSON', { status: 200, body: '{}' }, 1], ['200 with null', { status: 200, body: 'null' }, 1], ['200 page', { status: 200, body: '<html>' }, 1],
  ['200 without a body', { status: 200 }, 1], ['202 with JSON', { status: 202, body: '{"ok":true}' }, 1], ['202 without a body', { status: 202 }, 1],
  ['the refusal under another field', { status: 401, body: GONE.body.replace('error', 'message') }, 1],
  ['403 from a proxy', { status: 403, body: '<html>' }, 1], ['401 of unknown origin', { status: 401, body: '{"error":"login required"}' }, 1], ['offline', 'offline', 1],
];

test('a late answer to Disconnect never touches a later connection, its progress or its queue', async t => {
  for (const [name, late, notices] of LATE) for (const invalid of [true, false]) {
    let release = () => {};
    const p = await start(t, saved({ invalid, job }), async (request, token) => {
      if (request.method !== 'DELETE' || token !== TOKEN) return;
      await new Promise<void>(resolve => { release = resolve; });
      if (late === 'offline') throw new Error('net::ERR');
      return late;
    });
    const disconnecting = [p.plugin.disconnect(), p.plugin.disconnect()]; // A double click.
    await flush();
    disconnecting.push(p.plugin.disconnect()); // And once more while the request is under way.
    assert.equal(p.config().secretID, '', name);
    assert.equal(p.secrets.get('loxovi-secret'), '', name);

    await p.plugin.connect(FRESH, NEW);
    await p.plugin.startRange({ preset: 'all', from: null, chosenAt: 2 }, 0);
    await flush();
    assert.equal(p.config().state.cursor, '42', name);
    p.plugin.config = { ...p.plugin.config, job } as Plugin['config'];
    (p.plugin as unknown as { save(): void; setQueue(q: unknown): void }).setQueue(queue);
    (p.plugin as unknown as { save(): void }).save();
    const before = p.state();

    release(); await Promise.all(disconnecting); await flush();
    assert.deepEqual(p.state(), before, name);
    assert.equal(p.secrets.get(p.config().secretID), FRESH, name);
    assert.deepEqual(p.requests.filter(r => r.startsWith('DELETE')), ['DELETE /connection'], name);
    assert.equal(p.notices.length, notices, `${name}: ${p.notices.join()}`);
    p.plugin.onunload();
  }
});

test('replacing a connection: a late answer about the old one only decides about the notice', async t => {
  for (const [name, late, notices] of LATE) {
    let release = () => {};
    const p = await start(t, saved({ invalid: true, job }), async (request, token) => {
      if (request.method !== 'DELETE' || token !== TOKEN) return;
      await new Promise<void>(resolve => { release = resolve; });
      if (late === 'offline') throw new Error('net::ERR');
      return late;
    });
    await p.plugin.connect(FRESH, NEW); await flush();
    const before = p.state();
    assert.equal(p.config().state.cursor, '42', name);
    release(); await flush();
    assert.deepEqual(p.state(), before, name);
    assert.equal(p.secrets.get(p.config().secretID), FRESH, name);
    assert.deepEqual(p.requests.filter(r => r.startsWith('DELETE')), ['DELETE /connection'], name);
    assert.equal(p.notices.length, notices, `${name}: ${p.notices.join()}`);
    p.plugin.onunload();
  }
});

test('Disconnect waiting for a running sync leaves a connection made meanwhile alone', async t => {
  let release = () => {};
  const p = await start(t, saved(), async request => { if (request.url.includes('/changes')) await new Promise<void>(resolve => { release = resolve; }); });
  void p.plugin.syncNow(); await flush();
  const connecting = p.plugin.connect(FRESH, NEW); await flush();
  const disconnecting = p.plugin.disconnect(); await flush();
  release(); await Promise.all([connecting, disconnecting]); await flush();
  assert.equal(p.secrets.get(p.config().secretID), FRESH);
  assert.deepEqual(p.requests.filter(r => r.startsWith('DELETE')), ['DELETE /connection']); // The old one, once.
});

test('only the service\'s own refusal stops syncing until you reconnect', async t => {
  for (const refusal of [GONE, SCOPE]) {
    const p = await start(t, saved(), request => request.url.endsWith('/me') ? refusal : undefined);
    await p.plugin.syncNow();
    assert.equal(p.config().invalid, true);
    assert.deepEqual([p.plugin.phase.kind, p.notices.length], ['paused', 1]);
    await p.plugin.syncNow();
    assert.equal(p.requests.length, 1, 'no more requests');
  }
});

test('the "no longer valid" notice: its button only opens the sign-in; it goes away once signing in worked, on Disconnect and on unload', async t => {
  let refused = true;
  const p = await start(t, saved(), request => refused && request.url.endsWith('/me') ? GONE : undefined);
  await p.plugin.syncNow();
  const [notice] = p.shown;
  const only = (message: string) => assert.deepEqual([...p.shown], [notice], message);
  assert.equal(p.shown.size, 1);
  notice.press();
  only('opening the sign-in keeps it');
  notice.press();
  assert.equal(p.modals.length, 1, 'one dialog');
  await assert.rejects(p.plugin.connect(FRESH, NEW)); await flush();
  only('a failed sign-in keeps it');
  p.modals[0].close(); await flush();
  assert.equal(p.modals.length, 0);
  only('cancelling keeps it');

  notice.press();
  assert.equal(p.modals.length, 1, 'opens again after cancelling');
  refused = false;
  await p.plugin.connect(FRESH, NEW); p.modals[0].close(); await flush();
  assert.equal(p.shown.size, 0, 'signed in');
  assert.equal(p.notices.length, 1);

  refused = true;
  await p.plugin.syncNow(); await p.plugin.syncNow();
  assert.deepEqual([p.shown.size, p.notices.length], [1, 2], 'refused again later: one new notice');
  refused = false;
  await p.plugin.disconnect();
  assert.equal(p.shown.size, 0, 'disconnected');

  const q = await start(t, saved(), () => GONE);
  await q.plugin.syncNow();
  [...q.shown][0].press();
  assert.deepEqual([q.shown.size, q.modals.length], [1, 1]);
  q.plugin.onunload();
  assert.deepEqual([q.shown.size, q.modals.length], [0, 0], 'unloaded');
});

// Every place where the plugin waits for an answer, and what it was doing.
type Rig = Awaited<ReturnType<typeof start>>;
const UPSERT = '{"changes":[{"cursor":"43","recording_id":"rec_1","revision":"7","kind":"upsert"}],"next_cursor":"43","has_more":false}';
const CONTENT = '/recordings/rec_1';
const sync = (p: Rig) => p.plugin.syncNow();
const WAITING: [string, string, Record<string, unknown>, (p: Rig) => Promise<unknown>][] = [
  ['/me', '/v1/me', {}, sync],
  ['change feed', '/changes', {}, sync],
  ['download', CONTENT, {}, sync],
  ['retry queue', CONTENT, { state: { cursor: '42', retry: ['rec_1'] } }, sync],
  ['history list', '/recordings?', { job: { ...job, queued: false, paused: false } }, sync],
  ['history download', CONTENT, { job: { ...job, paused: false } }, sync],
  ['first sync', '/changes', { state: { cursor: '0' } }, sync],
  ['manual sync', '/v1/me', {}, p => p.plugin.syncNow(true)],
  ['recreate', CONTENT, {}, p => p.plugin.recreate('rec_1')],
  ['sign-in check', '/v1/me', {}, p => p.plugin.connect(OTHER, NEW)],
  ['disconnect during a sync', '/v1/me', {}, p => { const running = p.plugin.syncNow(); return Promise.all([running, p.plugin.disconnect()]); }],
  ['re-export during a sync', '/v1/me', {}, p => { const running = p.plugin.syncNow(); return Promise.all([running, p.plugin.reexport()]); }],
  ['writer off during a sync', '/v1/me', {}, p => { const running = p.plugin.syncNow(); return Promise.all([running, p.plugin.setWriter(false)]); }],
];
test('after a reload, a late answer to the old copy changes nothing: the new connection and its progress stay', async t => {
  for (const [name, where, config, act] of WAITING) for (const late of [GONE, SCOPE, { status: 503 }, undefined]) {
    const label = `${name}, ${late?.status ?? 'success'}`;
    let release = () => {}, held = 0;
    const old = await start(t, saved(config), async request => {
      if (request.url.includes(where)) { held++; await new Promise<void>(resolve => { const before = release; release = () => { before(); resolve(); }; }); if (late) return late; }
      if (request.url.includes('cursor=42') && ['change feed', 'download'].includes(name)) return { status: 200, body: UPSERT };
    }, undefined, name === 'history download' ? [{ id: 'rec_1', created: 1 }] : queue);
    const waiting = act(old).catch(() => {}); await flush();
    assert.equal(held, 1, `${label}: waiting`);
    old.plugin.onunload();

    const now = await start(t, {}, request => request.url.includes('cursor=42') ? { status: 200, body: '{"changes":[{"cursor":"50","recording_id":"x","revision":"1","kind":"deleted"}],"next_cursor":"50","has_more":false}' } : undefined, old);
    await now.plugin.connect(FRESH, NEW);
    await now.plugin.startRange({ preset: 'all', from: null, chosenAt: 2 }, 0); await flush();
    await now.plugin.syncNow(); await new Promise(resolve => setTimeout(resolve, 5)); await flush(); // Its own follow-up runs are over.
    assert.equal(now.config().state.cursor, '50', label);
    const before = now.state(), requests = old.requests.length;

    release(); await waiting; await flush();
    assert.deepEqual(now.state(), before, label);
    assert.equal(now.secrets.get(now.config().secretID), FRESH, label);
    assert.deepEqual([now.config().invalid, now.config().connection.id], [false, 'c2'], label);
    assert.deepEqual([old.notices.length, old.files.size, old.saves()], [0, 0, 0], label);
    assert.equal(old.requests.length, requests, `${label}: no further requests`);
    now.plugin.onunload();
  }
});

test('after a reload with the same connection, a sign-in or Disconnect left over in the old copy does not take it away', async t => {
  const left: [string, (p: Rig) => Promise<unknown>][] = [['disconnect', p => p.plugin.disconnect()], ['connect', p => p.plugin.connect(OTHER, NEW)], ['sync', async () => {}]];
  for (const [name, act] of left) for (const late of [GONE, SCOPE, undefined]) {
    let release = () => {};
    const old = await start(t, saved(), async (request, token) => { if (token === TOKEN && request.url.endsWith('/me')) { await new Promise<void>(resolve => { release = resolve; }); return late; } });
    const waiting = Promise.all([old.plugin.syncNow(), act(old).catch(() => {})]); await flush(); // Waits for the running sync to stop.
    old.plugin.onunload();
    const now = await start(t, {}, () => {}, old);
    await now.plugin.syncNow(); await flush();
    const before = now.state(), requests = old.requests.length;
    release(); await waiting; await flush();
    assert.deepEqual(now.state(), before, name);
    assert.deepEqual([now.secrets.get('loxovi-secret'), now.config().secretID, now.config().state.cursor, now.config().invalid], [TOKEN, 'loxovi-secret', '42', false], name);
    assert.deepEqual([old.notices.length, old.requests.length], [0, requests], name);
    await now.plugin.syncNow();
    assert.equal(now.plugin.phase.kind, 'idle', name);
    now.plugin.onunload();
  }
});

test('after a reload, late revocation results and timers of the old copy stay silent', async t => {
  for (const act of [(p: Rig) => p.plugin.disconnect(), (p: Rig) => p.plugin.connect(FRESH, NEW)]) {
    let release = () => {};
    const old = await start(t, saved(), async request => { if (request.method === 'DELETE') { await new Promise<void>(resolve => { release = resolve; }); return { status: 503 }; } });
    const waiting = act(old); await flush();
    old.plugin.onunload();
    const before = old.state();
    release(); await waiting; await flush();
    old.plugin.signInUnconfirmed(); // An unfinished sign-in reporting back.
    assert.deepEqual([old.notices.length, old.state()], [0, before]);
  }
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const answer of [undefined, { status: 503 }]) {
    const old = await start(t, saved(), () => answer);
    void old.plugin.syncNow(); await flush();
    old.plugin.onunload();
    const before = old.state(), requests = old.requests.length;
    t.mock.timers.tick(600_000); await flush();
    assert.deepEqual([old.requests.length, old.state()], [requests, before]);
  }
});

test('unloading during the first read of data.json: nothing is registered or saved, and turning it on again works', async t => {
  let read = () => {};
  const old = await start(t, { ...saved(), device: '' }, () => {}, undefined, queue, new Promise<void>(resolve => { read = resolve; }));
  const before = old.state();
  old.plugin.onunload();
  read(); await old.loading; await flush();
  assert.deepEqual([old.registered(), old.saves(), old.requests.length, old.notices.length, old.state()], [0, 0, 0, 0, before]);

  const now = await start(t, {}, () => {}, old);
  assert.ok(now.registered() > 0);
  await now.plugin.connect(FRESH, NEW);
  await now.plugin.startRange({ preset: 'all', from: null, chosenAt: 2 }, 0); await flush();
  assert.deepEqual([now.config().connection.id, now.secrets.get(now.config().secretID), now.config().state.cursor, now.plugin.phase.kind], ['c2', FRESH, '42', 'idle']);
});

test('the recordings list: every page while running, no further page after unloading', async t => {
  const pages: Record<string, string> = { '': 'p2', p2: 'p3', p3: '' };
  const history = (p: Rig) => p.plugin.syncNow();
  const count = async (p: Rig) => {
    p.plugin.openRange('change');
    const modal = p.modals[0] as unknown as { render(): void; count(): Promise<void>; list: unknown[] };
    modal.render = () => {}; // Not under test; it needs Obsidian's DOM helpers.
    await modal.count();
    return modal.list.length;
  };
  for (const [name, act] of [['history', history], ['range dialog', count]] as [string, (p: Rig) => Promise<unknown>][]) for (const stopAt of ['', 'p2', undefined]) {
    const label = `${name}, unloaded during page "${stopAt}"`;
    let release = () => {};
    const p = await start(t, saved(name === 'history' ? { job: { ...job, queued: false, paused: false } } : {}), async request => {
      const url = new URL(request.url), cursor = url.searchParams.get('cursor') ?? '';
      if (!url.pathname.endsWith('/recordings')) return;
      if (cursor === stopAt) await new Promise<void>(resolve => { release = resolve; });
      return { status: 200, body: JSON.stringify({ recordings: [{ id: `rec_${cursor || 'p1'}`, created_at: '2026-12-18T02:15:00Z', ready: false, revision: '1' }], next_cursor: pages[cursor] }) };
    });
    const listed = () => p.requests.filter(r => r.startsWith('GET /recordings?')).length;
    const waiting = act(p); await flush();
    if (stopAt === undefined) {
      const n = await waiting;
      assert.equal(listed(), 3, label);
      if (name === 'range dialog') assert.equal(n, 3, label);
      p.plugin.onunload(); continue;
    }
    const before = p.state(), requests = p.requests.length;
    assert.equal(listed(), stopAt === '' ? 1 : 2, label);
    p.plugin.onunload();
    release(); await waiting; await flush();
    assert.deepEqual([p.requests.length, p.notices.length, p.state()], [requests, 0, before], label);
  }
});

test('unloading between two steps of writing a note stops before the next one', async t => {
  const p = await start(t, saved({ state: { cursor: '42', retry: ['rec_1'] } }), () => {});
  p.onFolder(() => p.plugin.onunload());
  const before = p.state();
  await p.plugin.syncNow();
  assert.deepEqual([p.files.size, p.notices.length, p.state()], [0, 0, before]);
});

test('an unexplained 401/403 pauses writing, is checked again by itself, and sync goes on from the same place', async t => {
  const odd: Answer[] = [
    { status: 401 }, { status: 403 }, { status: 403, body: '<html>Blocked</html>' }, { status: 401, body: '{"error":"login required"}' },
    { status: 401, body: '{"error":{"code":"x"}}' }, { status: 403, body: GONE.body }, { status: 401, body: SCOPE.body }, { status: 403, body: 'null' },
    { status: 401, body: GONE.body.replace('error', 'message') }, { status: 403, body: SCOPE.body.replace('error', 'message') },
  ];
  for (const answer of odd) for (const where of ['/me', '/changes']) {
    const name = `${where} ${JSON.stringify(answer)}`;
    let blocked = true;
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const p = await start(t, saved({ job }), request => blocked && request.url.includes(where) ? answer : undefined);
    const before = p.state();
    void p.plugin.syncNow(); await flush();
    assert.deepEqual([p.config().invalid, p.plugin.phase.kind, p.notices.length], [false, 'offline', 0], name);
    t.mock.timers.tick(30_000); await flush(); // Second check: still blocked, so the wait doubles.
    const checks = p.requests.filter(r => r === 'GET /me').length;
    assert.equal(checks, 2, name);
    assert.deepEqual(p.state(), before, `${name}: nothing changed`);
    assert.equal(p.files.size, 0);
    blocked = false;
    t.mock.timers.tick(30_000); await flush();
    assert.equal(p.requests.filter(r => r === 'GET /me').length, checks, `${name}: backs off`);
    t.mock.timers.tick(30_000); await flush();
    assert.equal(p.plugin.phase.kind, 'idle', name);
    assert.ok(p.requests.at(-1)!.startsWith('GET /changes?cursor=42'), name);
    assert.deepEqual([p.config().secretID, p.config().invalid], ['loxovi-secret', false]);
    p.plugin.onunload(); t.mock.timers.reset();
  }
});

test('paused by a refusal: reconnecting the same account goes on from 42; disconnecting first starts over', async t => {
  const reconnect = await start(t, saved({ invalid: true, job }), () => {});
  await reconnect.plugin.connect(FRESH, NEW); await flush();
  assert.ok(reconnect.requests.includes('GET /changes?cursor=42&limit=100 (new)'));
  assert.ok(!reconnect.requests.some(r => r.includes('cursor=0')));
  assert.deepEqual([reconnect.config().state.cursor, reconnect.config().askRange, reconnect.queue()], ['42', false, queue]);

  const first = await start(t, saved({ invalid: true, job }), () => {});
  await first.plugin.disconnect();
  assert.deepEqual([first.config().state.cursor, first.queue()], ['0', null]);
  await first.plugin.connect(FRESH, NEW);
  assert.deepEqual([first.config().state.cursor, first.config().askRange], ['0', true]);
});

test('the new address saved by hand under 0.6.2 stays saved and keeps its own folder', async t => {
  const page = (request: Request) => new URL(request.url).searchParams.get('cursor') === '42'
    ? { status: 200, body: '{"changes":[{"cursor":"43","recording_id":"rec_1","revision":"7","kind":"upsert"}],"next_cursor":"43","has_more":false}' } : undefined;
  const folders = [];
  for (const origin of [NEW, OLD]) {
    const p = await start(t, saved({ origin }), page);
    await p.plugin.syncNow();
    assert.equal(p.config().origin, origin);
    assert.equal(p.plugin.config.origin, NEW);
    folders.push([...p.files.keys()][0].split('/')[1]);
  }
  // sha256("<address>\nuser-1"), first 16 characters.
  const { createHash } = await import('node:crypto');
  assert.deepEqual(folders, [NEW, OLD].map(o => createHash('sha256').update(`${o}\nuser-1`).digest('hex').slice(0, 16)));
});
