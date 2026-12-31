import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ConnectView, connectError, connectSwitch, connectWithEmail, connectWithToken, Requester } from '../src/flow';
import { APIError, NetworkError } from '../src/sync';
import { setLang, t } from '../src/i18n';

const TOKEN = 'cci_' + 'a'.repeat(64);
type Call = { path: string; token: string; method: string; body?: unknown };

function fake(responses: Record<string, unknown | Error>): { request: Requester; calls: Call[] } {
  const calls: Call[] = [];
  const request = (async (path: string, token: string, method: string, body?: unknown) => {
    calls.push({ path, token, method, body });
    const value = responses[`${method} ${path}`];
    if (value instanceof Error) throw value;
    return value;
  }) as Requester;
  return { request, calls };
}

test('email: login once, create a mode=both connection, never keep the App session', async () => {
  const { request, calls } = fake({ 'POST /api/auth/login': { token: 'app-jwt' }, 'POST /api/user/integrations': { token: TOKEN } });
  const connected: string[] = [];
  await connectWithEmail(request, ' me@example.com ', 'pw', 'Obsidian · Mac', async t => { connected.push(t); });
  assert.deepEqual(calls.map(c => `${c.method} ${c.path}`), ['POST /api/auth/login', 'POST /api/user/integrations']);
  assert.deepEqual(calls[0].body, { email: 'me@example.com', password: 'pw' });
  assert.deepEqual(calls[1].body, { name: 'Obsidian · Mac', mode: 'both' });
  assert.equal(calls[1].token, 'app-jwt');
  assert.deepEqual(connected, [TOKEN]);
});

test('email: a failure after creating the connection revokes it', async () => {
  const { request, calls } = fake({ 'POST /api/auth/login': { token: 'app-jwt' }, 'POST /api/user/integrations': { token: TOKEN }, 'DELETE /api/integrations/v1/connection': undefined });
  await assert.rejects(connectWithEmail(request, 'a@b.c', 'pw', 'Obsidian', async () => { throw new Error('boom'); }), /boom/);
  assert.deepEqual(calls.at(-1), { path: '/api/integrations/v1/connection', token: TOKEN, method: 'DELETE', body: undefined });
});

test('email: wrong credentials and empty fields map to the inline error', async () => {
  setLang('zh');
  const { request } = fake({ 'POST /api/auth/login': new APIError(401) });
  await assert.rejects(connectWithEmail(request, 'a@b.c', 'bad', 'O', async () => {}), e => connectError(e, 'email') === '邮箱或密码不对。');
  const bad = fake({ 'POST /api/auth/login': new APIError(400) });
  await assert.rejects(connectWithEmail(bad.request, 'a@b.c', 'x', 'O', async () => {}), e => connectError(e, 'email') === '邮箱或密码不对。');
  const none = fake({});
  await assert.rejects(connectWithEmail(none.request, '', '', 'O', async () => {}));
  assert.equal(none.calls.length, 0, 'nothing is sent without both fields');
});

test('token: only cci_ tokens are accepted', async () => {
  setLang('en');
  const seen: string[] = [];
  await connectWithToken(` ${TOKEN} `, async t => { seen.push(t); });
  assert.deepEqual(seen, [TOKEN]);
  await assert.rejects(connectWithToken('eyJhbGciOi.app.jwt', async () => assert.fail('must not connect')),
    e => connectError(e, 'token') === 'That doesn’t look like a loxovi connection token.');
});

test('errors: offline, rate limit, revoked token, 50-connection limit', () => {
  setLang('zh');
  assert.equal(connectError(new NetworkError('x'), 'qr'), '连不上 loxovi，检查网络后重试');
  assert.equal(connectError(new APIError(429), 'qr'), '尝试太频繁，请几分钟后再试');
  assert.equal(connectError(new APIError(401), 'token'), '这个令牌已过期或被撤销。');
  assert.match(connectError(new APIError(400, 'this account already has 50 active connections; revoke one in Connected apps and try again'), 'email'), /50 个连接/);
  assert.equal(connectError(new Error('weird'), 'email'), '连接失败，请重试。');
});

test('connect dialog: every view links on, and the QR code is always reachable (no dead end)', () => {
  // Tokens hidden (0.6): QR ↔ email, desktop and phone alike.
  assert.deepEqual(connectSwitch('qr', false), { key: 'connect.useEmail', to: 'email' });
  assert.deepEqual(connectSwitch('email', false), { key: 'connect.useQr', to: 'qr' });
  setLang('en'); assert.equal(t('connect.useQr'), 'Use QR code instead');
  setLang('zh'); assert.equal(t('connect.useQr'), '改用扫码');
  for (const showToken of [false, true]) {
    for (const start of ['qr', 'email', 'token'] as const) {
      // Following the links from any view gets back to the QR code within 3 steps.
      let view: ConnectView = start, steps = 0;
      do { view = connectSwitch(view, showToken).to; steps++; } while (view !== 'qr' && steps < 3);
      assert.equal(view, 'qr', `${start} (tokens ${showToken ? 'shown' : 'hidden'}) never leads back to the QR code`);
    }
  }
  // Tokens shown: QR → email → token → QR.
  assert.deepEqual(['qr', 'email', 'token'].map(v => connectSwitch(v as ConnectView, true).to), ['email', 'token', 'qr']);
});

test('email cancelled after the connection was created: only the new one is revoked; an unconfirmed revocation is reported', async () => {
  const answers: [string, unknown, number][] = [
    ['204', undefined, 0],
    ['401 in the service\'s words', new APIError(401, 'invalid, expired or revoked integration token'), 0],
    ['401 of unknown origin', new APIError(401), 1], ['403', new APIError(403), 1], ['503', new APIError(503), 1], ['offline', new NetworkError('x'), 1],
    ['a page answering 200', {}, 1],
  ];
  for (const [name, answer, expected] of answers) {
    let active = true, warnings = 0;
    const { request, calls } = fake({ 'POST /api/auth/login': { token: 'app-jwt' }, 'DELETE /api/integrations/v1/connection': answer });
    const late = (async (path: string, token: string, method: string, body?: unknown) => {
      if (path !== '/api/user/integrations') return request(path, token, method, body);
      active = false; return { token: TOKEN }; // The dialog closes while the connection is being created.
    }) as Requester;
    await assert.rejects(connectWithEmail(late, 'a@b.c', 'pw', 'O', async () => assert.fail('connected after closing'), () => active, () => { warnings++; }), /cancelled/, name);
    assert.deepEqual(calls.filter(c => c.method === 'DELETE').map(c => c.token), [TOKEN], name);
    assert.equal(warnings, expected, name);
  }
});

test('email: a lost answer to creating the connection is reported, a refusal is not', async () => {
  for (const [answer, expected] of [[new NetworkError('timeout'), 1], [new APIError(502), 1], [new SyntaxError('not JSON'), 1], [{ token: 'odd' }, 1], [new APIError(400, 'limit'), 0], [new APIError(401), 0]] as [unknown, number][]) {
    let warnings = 0;
    const { request, calls } = fake({ 'POST /api/auth/login': { token: 'app-jwt' }, 'POST /api/user/integrations': answer });
    await assert.rejects(connectWithEmail(request, 'a@b.c', 'pw', 'O', async () => {}, () => true, () => { warnings++; }));
    assert.equal(warnings, expected, String(answer));
    assert.ok(calls.every(c => c.method !== 'DELETE'));
  }
});
