import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ConnectView, connectError, connectSwitch, connectWithEmail, connectWithToken, Requester, sendEmailCode } from '../src/flow';
import { APIError, NetworkError } from '../src/sync';
import { UserError, setLang, t } from '../src/i18n';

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
  const { request, calls } = fake({ 'POST /api/auth/email/login': { token: 'app-jwt' }, 'POST /api/user/integrations': { token: TOKEN } });
  const connected: string[] = [];
  await connectWithEmail(request, ' Me@Example.com ', ' 123 ４56 ', 'Obsidian · Mac', async t => { connected.push(t); });
  assert.deepEqual(calls.map(c => `${c.method} ${c.path}`), ['POST /api/auth/email/login', 'POST /api/user/integrations', 'POST /api/auth/logout']);
  assert.equal(calls[2].token, 'app-jwt', 'ends its own sign-in');
  assert.deepEqual(calls[0].body, { email: 'me@example.com', code: '123456', existing_only: true });
  assert.deepEqual(calls[1].body, { name: 'Obsidian · Mac', mode: 'both' });
  assert.equal(calls[1].token, 'app-jwt');
  assert.deepEqual(connected, [TOKEN]);
});

test('email: a failure after creating the connection revokes it', async () => {
  const { request, calls } = fake({ 'POST /api/auth/email/login': { token: 'app-jwt' }, 'POST /api/user/integrations': { token: TOKEN }, 'DELETE /api/integrations/v1/connection': undefined });
  await assert.rejects(connectWithEmail(request, 'a@b.c', '123456', 'Obsidian', async () => { throw new Error('boom'); }), /boom/);
  assert.deepEqual(calls.at(-1), { path: '/api/integrations/v1/connection', token: TOKEN, method: 'DELETE', body: undefined });
});

const refusal = (status: number, code: string, retryAfter?: number) => new APIError(status, '', code, retryAfter);
test('email: what the server refuses is explained, in both languages', async () => {
  const cases: [APIError | NetworkError, RegExp, RegExp][] = [
    [refusal(401, 'invalid_code'), /验证码不对/, /code isn’t right/], [refusal(401, 'code_expired'), /已过期/, /expired/], [refusal(401, 'too_many_attempts'), /次数太多/, /Too many wrong codes/],
    [refusal(409, 'password_required'), /没在 loxovi App 里验证过.*扫码/, /never verified.*QR code/], [refusal(403, 'account_disabled'), /已停用/, /disabled/],
    [refusal(503, 'delivery_failed'), /邮件没发出去/, /couldn’t be sent/], [refusal(400, 'invalid_request'), /邮箱格式不对/, /doesn’t look like an email/],
    [refusal(429, 'rate_limited', 52), / 52 秒后/, / 52 s/], [refusal(429, 'rate_limited', 3000), / 50 分钟后/, / 50 min/], [refusal(429, 'rate_limited'), /几分钟后/, /few minutes/],
    [refusal(404, 'account_not_found'), /还没有 loxovi 账号.*Apple 登录的请改用扫码/, /no loxovi account.*QR code/],
    [new APIError(404), /^连接失败，请重试。$/, /^Couldn’t connect/], [new APIError(404, 'page not found'), /^连接失败，请重试。$/, /^Couldn’t connect/], [refusal(404, 'not_found'), /^连接失败，请重试。$/, /^Couldn’t connect/],
    [refusal(503, 'service_unavailable'), /^连接失败，请重试。$/, /Try again/], [new NetworkError('x'), /连不上/, /reach/],
    // No code of ours (a proxy, a sign-in page): says nothing about the code or the address.
    [new APIError(401), /^连接失败，请重试。$/, /^Couldn’t connect/], [new APIError(403), /^连接失败，请重试。$/, /^Couldn’t connect/],
  ];
  for (const [error, zh, en] of cases) {
    const { request, calls } = fake({ 'POST /api/auth/email/login': error });
    await assert.rejects(connectWithEmail(request, 'a@b.c', '123456', 'O', async () => assert.fail('connected')), e => {
      setLang('zh'); assert.match(connectError(e, 'email'), zh); setLang('en'); assert.match(connectError(e, 'email'), en); setLang('zh'); return true;
    });
    assert.equal(calls.length, 1);
  }
});

test('email: nothing is sent for an impossible address or code', async () => {
  const { request, calls } = fake({});
  for (const email of ['', 'me', 'me@', 'a b@c.d']) await assert.rejects(sendEmailCode(request, email, 'en'), e => e instanceof UserError && e.key === 'connect.error.emailFormat');
  for (const code of ['', '12345', '1234567', 'abcdef']) await assert.rejects(connectWithEmail(request, 'a@b.c', code, 'O', async () => {}), e => e instanceof UserError && e.key === 'connect.error.codeFormat');
  assert.equal(calls.length, 0);
});

test('email: asking for a code names the purpose and the language of the mail', async () => {
  for (const [lang, locale] of [['zh', 'zh-Hans'], ['en', 'en']] as const) {
    const { request, calls } = fake({ 'POST /api/auth/email/send': { ok: true, mock: false } });
    await sendEmailCode(request, ' Me@Example.com ', lang);
    assert.deepEqual(calls, [{ path: '/api/auth/email/send', token: '', method: 'POST', body: { email: 'me@example.com', scene: 'login', locale } }]);
  }
  await assert.rejects(sendEmailCode(fake({ 'POST /api/auth/email/send': {} }).request, 'a@b.c', 'en'));
});

test('email: an older server that created an account anyway: it is not connected', async () => {
  setLang('zh');
  const { request, calls } = fake({ 'POST /api/auth/email/login': { token: 'app-jwt', isNewUser: true }, 'POST /api/user/integrations': { token: TOKEN } });
  let used = 0;
  await assert.rejects(connectWithEmail(request, 'typo@b.c', '123456', 'O', async () => assert.fail('connected'), { codeUsed: () => { used++; }, unconfirmed: () => assert.fail('nothing was created') }),
    e => /typo@b\.c 原来没有 loxovi 账号.*没有连接/.test(connectError(e, 'email')));
  assert.deepEqual([calls.map(c => c.path), used], [['/api/auth/email/login', '/api/auth/logout'], 1]);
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
    const { request, calls } = fake({ 'POST /api/auth/email/login': { token: 'app-jwt' }, 'DELETE /api/integrations/v1/connection': answer });
    const late = (async (path: string, token: string, method: string, body?: unknown) => {
      if (path !== '/api/user/integrations') return request(path, token, method, body);
      active = false; return { token: TOKEN }; // The dialog closes while the connection is being created.
    }) as Requester;
    await assert.rejects(connectWithEmail(late, 'a@b.c', '123456', 'O', async () => assert.fail('connected after closing'), { active: () => active, unconfirmed: () => { warnings++; } }), /cancelled/, name);
    assert.deepEqual(calls.filter(c => c.method === 'DELETE').map(c => c.token), [TOKEN], name);
    assert.equal(warnings, expected, name);
  }
});

test('email: a lost answer to creating the connection is reported, a refusal is not', async () => {
  for (const [answer, expected] of [[new NetworkError('timeout'), 1], [new APIError(502), 1], [new SyntaxError('not JSON'), 1], [{ token: 'odd' }, 1], [new APIError(400, 'limit'), 0], [new APIError(401), 0]] as [unknown, number][]) {
    let warnings = 0;
    const { request, calls } = fake({ 'POST /api/auth/email/login': { token: 'app-jwt' }, 'POST /api/user/integrations': answer });
    await assert.rejects(connectWithEmail(request, 'a@b.c', '123456', 'O', async () => {}, { unconfirmed: () => { warnings++; } }));
    assert.equal(warnings, expected, String(answer));
    assert.ok(calls.every(c => c.method !== 'DELETE'));
  }
});
