import { TestContext, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

// The real sign-in dialog on stand-ins for Obsidian's elements and a scripted
// server: sending a code, waiting, changing the address, failing, cancelling.
const TOKEN = 'cci_' + 'd'.repeat(64), JWT = 'app-session-secret', CODE = '123456';
const bundled = build({ stdin: { contents: "export { ConnectModal } from './src/connect'; export { setLang } from './src/i18n'; export { APIError } from './src/sync';", resolveDir: process.cwd(), loader: 'ts' },
  bundle: true, write: false, external: ['obsidian'], format: 'cjs', platform: 'node', target: 'es2022', logLevel: 'silent' });
const flush = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)); };

type Options = { cls?: string; text?: string; type?: string; attr?: Record<string, string> };
type Event = { preventDefault(): void };
class El {
  children: El[] = []; classes = new Set<string>(); attrs: Record<string, string> = {}; text = ''; value = ''; disabled = false;
  private handlers = new Map<string, ((event: Event) => void)[]>();
  constructor(public tag = 'div', o: Options = {}) { this.text = o.text ?? ''; this.addClass(...(o.cls ?? '').split(' ').filter(Boolean)); this.attrs = { ...o.attr, ...(o.type ? { type: o.type } : {}) }; }
  createEl(tag: string, o?: Options) { const el = new El(tag, o); this.children.push(el); return el; }
  createDiv(o?: Options) { return this.createEl('div', o); }
  createSpan(o?: Options) { return this.createEl('span', o); }
  addClass(...names: string[]) { for (const n of names) this.classes.add(n); }
  removeClass(name: string) { this.classes.delete(name); }
  setText(text: string) { this.text = text; }
  setAttribute(name: string, value: string) { this.attrs[name] = value; }
  removeAttribute(name: string) { delete this.attrs[name]; }
  addEventListener(name: string, handler: (event: Event) => void) { this.handlers.set(name, [...this.handlers.get(name) ?? [], handler]); }
  fire(name: string) { for (const h of this.handlers.get(name) ?? []) h({ preventDefault() {} }); }
  empty() { this.children = []; }
  focus() {}
  all(): El[] { return [this, ...this.children.flatMap(c => c.all())]; }
}

type Body = { email?: string; code?: string; scene?: string; locale?: string; name?: string; mode?: string; device_secret?: string };
type Call = { path: string; method: string; token: string; body?: Body };
type Answer = { status: number; json?: unknown } | 'offline' | undefined;
const refuse = (status: number, code: string, retryAfter?: number): Answer => ({ status, json: { error: { code, message: 'English', retryAfter } } });

async function open(t: TestContext, script: (call: Call) => Promise<Answer | void> | Answer | void, { mobile = true, lang = 'zh' } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });
  t.after(() => t.mock.timers.reset());
  const calls: Call[] = [], toasts: string[] = [], connected: string[] = [];
  let unconfirmed = 0, connectFails: unknown;
  class Modal {
    contentEl = new El(); modalEl = new El(); opened = false;
    open() { this.opened = true; this.onOpen(); }
    close() { if (!this.opened) return; this.opened = false; this.onClose(); }
    onOpen() {} onClose() {}
  }
  const obsidian = {
    Modal, Platform: { isMobile: mobile }, setIcon() {},
    requestUrl: async (r: { url: string; method: string; headers: Record<string, string>; body?: string }) => {
      const call: Call = { path: new URL(r.url).pathname, method: r.method, token: (r.headers.Authorization ?? '').slice(7), body: r.body ? JSON.parse(r.body) as Body : undefined };
      calls.push(call);
      const answer = await script(call) ?? { status: 200, json: call.path === '/api/auth/email/send' ? { ok: true, mock: false } : call.path === '/api/auth/email/login' ? { token: JWT, isNewUser: false, user: {} }
        : call.path === '/api/user/integrations' ? { token: TOKEN } : call.path === '/api/auth/logout' ? { ok: true } : undefined };
      if (answer === 'offline') throw new Error('net::ERR_INTERNET_DISCONNECTED');
      return { status: call.method === 'DELETE' && answer.status === 200 || call.path.endsWith('/pair/cancel') ? 204 : answer.status, headers: {}, json: answer.json };
    },
  };
  const module = { exports: {} as { ConnectModal: new (app: unknown, plugin: unknown, closed: () => void) => InstanceType<typeof Modal>; setLang(lang: string): void; APIError: new (status: number, detail?: string) => Error } };
  const require = createRequire(import.meta.url);
  new Function('module', 'exports', 'require', (await bundled).outputFiles[0].text)(module, module.exports, (id: string) => id === 'obsidian' ? obsidian : require(id));
  module.exports.setLang(lang);
  const plugin = {
    config: { origin: 'https://api.loxovi.ai', device: 'mac-3f9c' }, sentCodes: new Map<string, unknown>(),
    connect: async (token: string, _origin: string, active: () => boolean) => { if (connectFails) throw connectFails; if (!active()) throw new Error('cancelled'); connected.push(token); },
    signInUnconfirmed: () => { unconfirmed++; }, toast: (text: string) => { toasts.push(text); },
  };
  let modal!: InstanceType<typeof Modal>;
  const reopen = () => { modal = new module.exports.ConnectModal({}, plugin, () => {}); modal.open(); };
  reopen();
  const visible = () => modal.contentEl.all().filter(e => !e.classes.has('is-hidden'));
  const button = (text: string) => { const b = visible().find(e => (e.tag === 'button' || e.tag === 'a') && e.text.startsWith(text)); assert.ok(b, `no “${text}” in: ${visible().map(e => e.text).filter(Boolean).join(' | ')}`); return b; };
  const press = async (text: string) => { const b = button(text); if (!b.disabled) b.fire('click'); await flush(); };
  const input = () => visible().find(e => e.tag === 'input')!;
  return {
    calls, toasts, connected, plugin, reopen, button, press, input, APIError: module.exports.APIError,
    get opened() { return modal.opened; }, close: () => modal.close(), unconfirmed: () => unconfirmed, failConnect: (e: unknown) => { connectFails = e; },
    type: (value: string) => { const el = input(); el.value = value; el.fire('input'); },
    enter: async () => { visible().find(e => e.tag === 'form')!.fire('submit'); await flush(); },
    error: () => visible().find(e => e.classes.has('loxovi-field-error'))?.text,
    shows: (text: string) => visible().some(e => e.text.includes(text)),
    paths: () => calls.filter(c => !c.path.includes('/pair/')).map(c => `${c.method} ${c.path}`),
    tick: async (ms: number) => { t.mock.timers.tick(ms); await flush(); },
    toCode: async function (email = 'me@example.com') { this.type(email); await press('发送验证码'); assert.ok(this.shows(`验证码已发到 ${email}`), this.error()); },
  };
}

const SEND = 'POST /api/auth/email/send', LOGIN = 'POST /api/auth/email/login', CREATE = 'POST /api/user/integrations', REVOKE = 'DELETE /api/integrations/v1/connection', LOGOUT = 'POST /api/auth/logout';

test('dialog: email, code, connected; the session token goes nowhere but into creating the connection', async t => {
  const logged: unknown[] = [];
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) t.mock.method(console, level, (...args: unknown[]) => { logged.push(args); });
  const d = await open(t, () => undefined);
  assert.equal(d.input().attrs.type, 'email', 'phones start with the email');
  await d.toCode(' Me@Example.com '.trim().toLowerCase());
  assert.deepEqual([d.input().attrs.autocomplete, d.input().attrs.inputmode], ['one-time-code', 'numeric']);
  d.type('123 456'); await d.enter();
  assert.deepEqual(d.paths(), [SEND, LOGIN, CREATE, LOGOUT]);
  assert.deepEqual(d.calls.map(c => c.body), [{ email: 'me@example.com', scene: 'login', locale: 'zh-Hans' }, { email: 'me@example.com', code: CODE, existing_only: true }, { name: 'Obsidian · Mac', mode: 'both' }, undefined]);
  assert.deepEqual(d.calls.map(c => c.token), ['', '', JWT, JWT]);
  assert.deepEqual([d.connected, d.opened, d.unconfirmed()], [[TOKEN], false, 0]);
  const kept = JSON.stringify([d.plugin, ...d.plugin.sentCodes]);
  assert.ok(kept.includes('me@example.com') && !kept.includes(JWT) && !kept.includes(CODE));
  assert.deepEqual(logged, []);
});

test('dialog: desktop starts with the QR code; both links stay', async t => {
  const d = await open(t, call => call.path.endsWith('/pair/start') ? 'offline' : undefined, { mobile: false, lang: 'en' });
  await d.press('Use email instead'); assert.equal(d.input().attrs.type, 'email');
  d.type('me@example.com'); await d.press('Send code'); assert.ok(d.shows('We sent a 6-digit code to me@example.com'));
  assert.equal(d.calls.at(-1)!.body!.locale, 'en');
  await d.press('Use QR code instead'); await d.press('Use email instead');
  assert.equal(d.input().value, 'me@example.com', 'the address is still there');
});

test('dialog: ending the session may fail or take forever; the connection stands', async t => {
  for (const answer of ['offline', { status: 503 }, { status: 401 }, 'hangs'] as const) {
    const d = await open(t, async call => { if (call.path !== '/api/auth/logout') return; if (answer === 'hangs') await new Promise(() => {}); return answer as Answer; });
    await d.toCode(); d.type(CODE); await d.press('连接');
    assert.deepEqual([d.connected, d.opened, d.unconfirmed(), d.toasts], [[TOKEN], false, 0, []], JSON.stringify(answer));
    assert.deepEqual(d.paths(), [SEND, LOGIN, CREATE, LOGOUT]);
    t.mock.timers.reset();
  }
});

test('dialog: the next code can be asked for after a minute, and the server may ask for longer', async t => {
  let limited = false;
  const d = await open(t, call => limited && call.path.endsWith('/send') ? refuse(429, 'rate_limited', 120) : undefined);
  await d.toCode();
  assert.equal(d.button('60 秒后可重新发送').disabled, true);
  await d.press('60 秒后'); assert.equal(d.calls.length, 1, 'not before');
  await d.tick(59_000); assert.equal(d.button('1 秒后可重新发送').disabled, true);
  await d.tick(1_000); assert.equal(d.button('重新发送').disabled, false);
  await d.press('重新发送');
  assert.deepEqual(d.paths(), [SEND, SEND]);
  assert.equal(d.button('60 秒后可重新发送').disabled, true, 'starts over');
  await d.tick(60_000); limited = true; await d.press('重新发送');
  assert.equal(d.button('120 秒后可重新发送').disabled, true);
});

test('dialog: closing to read the email loses nothing; asking again leads on to the code', async t => {
  let sends = 0;
  const d = await open(t, call => call.path.endsWith('/send') && ++sends > 1 ? refuse(429, 'rate_limited', 41) : undefined);
  await d.toCode(); await d.tick(19_000); d.close(); d.reopen();
  assert.equal(d.input().value, 'me@example.com');
  await d.press('发送验证码');
  assert.ok(d.shows('验证码已发到 me@example.com')); assert.equal(d.button('41 秒后').disabled, true);
  // Another address has its own limit: the refusal is shown, not the code form.
  await d.press('换个邮箱'); d.type('other@example.com'); await d.press('发送验证码');
  assert.match(d.error()!, /41 秒后再试/); assert.equal(d.input().attrs.type, 'email');
  // Back to the first address: its code is still good.
  d.type('me@example.com'); await d.press('发送验证码'); assert.ok(d.shows('验证码已发到 me@example.com'));
  d.type(CODE); await d.press('连接'); assert.deepEqual([d.connected, d.calls.find(c => c.path.endsWith('/login'))!.body!.email], [[TOKEN], 'me@example.com']);
});

test('dialog: a wrong code can be corrected; a dead one needs a new code', async t => {
  let answer: Answer = refuse(401, 'invalid_code');
  const d = await open(t, call => call.path.endsWith('/login') ? answer : undefined);
  await d.toCode(); d.type('000000'); await d.press('连接');
  assert.match(d.error()!, /验证码不对/); assert.equal(d.input().value, ''); assert.equal(d.button('连接').disabled, false);
  d.type('12'); assert.equal(d.error(), undefined, 'typing clears the error');
  const before = d.calls.length; await d.press('连接'); assert.match(d.error()!, /6 位数字/); assert.equal(d.calls.length, before);
  for (const [dead, text] of [[refuse(401, 'code_expired'), /已过期/], [refuse(401, 'too_many_attempts'), /次数太多/], [refuse(409, 'password_required'), /验证过.*改用扫码/], [refuse(403, 'account_disabled'), /已停用/], [refuse(404, 'account_not_found'), /还没有 loxovi 账号.*改用扫码/]] as [Answer, RegExp][]) {
    answer = dead; d.type(CODE); await d.press('连接');
    assert.match(d.error()!, text); assert.equal(d.button('连接').disabled, true);
    const n = d.calls.length; d.type(CODE); await d.enter(); assert.equal(d.calls.length, n, 'Enter does not get around it');
    await d.tick(60_000); await d.press('重新发送'); assert.equal(d.button('连接').disabled, false);
  }
  answer = undefined; d.type(CODE); await d.press('连接');
  assert.deepEqual([d.connected.length, d.opened], [1, false]);
  assert.equal(d.calls.filter(c => c.path === '/api/user/integrations').length, 1);
});

test('dialog: no account for the address: says so, creates and connects nothing, and another address works', async t => {
  const d = await open(t, call => call.path.endsWith('/login') && call.body!.email === 'typo@example.com' ? refuse(404, 'account_not_found') : undefined);
  assert.ok(d.shows('填登录 loxovi App 用的邮箱。') && !d.shows('空账号'));
  await d.toCode('typo@example.com'); d.type(CODE); await d.press('连接');
  assert.match(d.error()!, /^这个邮箱还没有 loxovi 账号。请用登录 App 的邮箱；用 Apple 登录的请改用扫码。$/);
  assert.deepEqual([d.paths(), d.connected, d.opened], [[SEND, LOGIN], [], true]);
  await d.press('换个邮箱'); await d.toCode(); d.type(CODE); await d.press('连接');
  assert.deepEqual(d.connected, [TOKEN]);
});

test('dialog: a 404 from elsewhere is an ordinary failure and the code may be tried again', async t => {
  for (const json of [undefined, { error: 'not found' }, { error: { code: 'not_found' } }, { error: { message: 'account_not_found' } }]) {
    const d = await open(t, call => call.path.endsWith('/login') ? { status: 404, json } : undefined);
    await d.toCode(); d.type(CODE); await d.press('连接');
    assert.equal(d.error(), '连接失败，请重试。'); assert.equal(d.button('连接').disabled, false);
    t.mock.timers.reset();
  }
});

test('dialog: an older server created an account anyway: says so, connects nothing', async t => {
  const d = await open(t, call => call.path.endsWith('/login') ? { status: 200, json: { token: JWT, isNewUser: true } } : undefined);
  await d.toCode('typo@example.com'); d.type(CODE); await d.press('连接');
  assert.match(d.error()!, /typo@example\.com 原来没有 loxovi 账号.*没有连接/);
  assert.deepEqual([d.paths(), d.connected, d.opened], [[SEND, LOGIN, LOGOUT], [], true]);
  await d.press('换个邮箱'); assert.equal(d.input().attrs.type, 'email');
});

test('dialog: failures after the code was accepted ask for a new one and leave no connection', async t => {
  const cases: [string, (d: Awaited<ReturnType<typeof open>>) => void, (call: Call) => Answer, string[], number][] = [
    ['50 connections', () => {}, c => c.path === '/api/user/integrations' ? { status: 400, json: { error: 'this account already has 50 active connections; revoke one' } } : undefined, [SEND, LOGIN, CREATE, LOGOUT], 0],
    ['offline while creating', () => {}, c => c.path === '/api/user/integrations' ? 'offline' : undefined, [SEND, LOGIN, CREATE, LOGOUT], 1],
    ['check failed', d => d.failConnect(new d.APIError(503)), () => undefined, [SEND, LOGIN, CREATE, LOGOUT, REVOKE], 0],
    ['check failed, not revoked', d => d.failConnect(new d.APIError(503)), c => c.method === 'DELETE' ? { status: 503 } : undefined, [SEND, LOGIN, CREATE, LOGOUT, REVOKE], 1],
  ];
  for (const [name, prepare, script, paths, unconfirmed] of cases) {
    const d = await open(t, script); prepare(d);
    await d.toCode(); d.type(CODE); await d.press('连接');
    assert.match(d.error()!, /这枚验证码已经用掉，要再试请重新发送/, name);
    assert.deepEqual([d.paths(), d.connected, d.unconfirmed(), d.button('连接').disabled], [paths, [], unconfirmed, true], name);
    if (name.startsWith('check')) assert.equal(d.calls.at(-1)!.token, TOKEN, 'only the new connection');
    t.mock.timers.reset();
  }
});

test('dialog: offline keeps what was entered possible; a lost answer still leads to the code', async t => {
  let offline = true, limited = false;
  const d = await open(t, call => offline ? 'offline' : limited && call.path.endsWith('/send') ? refuse(429, 'rate_limited', 30) : undefined);
  d.type('me@example.com'); await d.press('发送验证码');
  assert.match(d.error()!, /连不上/); assert.equal(d.input().value, 'me@example.com');
  offline = false; limited = true; await d.press('发送验证码'); // The mail had gone out after all.
  assert.ok(d.shows('验证码已发到 me@example.com'));
  offline = true; d.type(CODE); await d.press('连接');
  assert.match(d.error()!, /连不上/); assert.equal(d.button('连接').disabled, false);
  offline = false; d.type(CODE); await d.press('连接');
  assert.deepEqual(d.connected, [TOKEN]);
});

test('dialog: closing, switching or changing the address at any moment connects nothing', async t => {
  const leave: [string, (d: Awaited<ReturnType<typeof open>>) => Promise<void> | void][] = [['close', d => d.close()], ['switch', d => d.press('改用扫码')], ['change', d => d.press('换个邮箱')]];
  for (const [how, go] of leave) for (const at of ['/api/auth/email/login', '/api/user/integrations', 'new account']) {
    let release = () => {};
    const d = await open(t, async call => {
      if (call.path.endsWith('/pair/start')) return 'offline';
      if (call.path === (at === 'new account' ? '/api/auth/email/login' : at)) { await new Promise<void>(resolve => { release = resolve; }); if (at === 'new account') return { status: 200, json: { token: JWT, isNewUser: true } }; }
    });
    await d.toCode(); d.type(CODE); await d.press('连接');
    await go(d); release(); await flush();
    const label = `${how} during ${at}`;
    assert.deepEqual(d.paths(), at === '/api/user/integrations' ? [SEND, LOGIN, CREATE, LOGOUT, REVOKE] : [SEND, LOGIN, LOGOUT], label);
    assert.deepEqual([d.connected, d.unconfirmed(), d.toasts.length], [[], 0, at === 'new account' ? 1 : 0], label);
    if (how !== 'close') assert.equal(d.error(), undefined, label);
    d.close(); const n = d.calls.length; await d.tick(600_000); assert.equal(d.calls.length, n, `${label}: no timer left`);
    t.mock.timers.reset();
  }
  // Closing while the code is being sent.
  let release = () => {};
  const d = await open(t, async call => { if (call.path.endsWith('/send')) await new Promise<void>(resolve => { release = resolve; }); });
  d.type('me@example.com'); await d.press('发送验证码'); d.close(); release(); await flush();
  assert.deepEqual([d.opened, d.paths(), d.connected], [false, [SEND], []]);
});
