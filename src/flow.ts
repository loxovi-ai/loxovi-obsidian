import { cleanCode, cleanEmail, emailLocale, looksLikeCode, looksLikeEmail } from './email-code';
import { Key, Lang, UserError, t } from './i18n';
import { APIError, NetworkError, ended } from './sync';

export type ConnectView = 'qr' | 'email' | 'token';
export type Requester = <T>(path: string, token: string, method: string, body?: unknown) => Promise<T>;

export const TOKEN = /^cci_[a-f0-9]{64}$/;

/**
 * The bottom-left link of the connect dialog. Every view links somewhere, so
 * you can always get back to the QR code; no view is a dead end.
 * With tokens shown: QR → email → token → QR (design L5's token → email link
 * would strand you away from the QR code). With tokens hidden: QR ↔ email.
 */
export function connectSwitch(view: ConnectView, showToken: boolean): { key: 'connect.useEmailOrToken' | 'connect.useEmail' | 'connect.useToken' | 'connect.useQr'; to: ConnectView } {
  if (view === 'qr') return showToken ? { key: 'connect.useEmailOrToken', to: 'email' } : { key: 'connect.useEmail', to: 'email' };
  if (view === 'email') return showToken ? { key: 'connect.useToken', to: 'token' } : { key: 'connect.useQr', to: 'qr' };
  return { key: 'connect.useQr', to: 'qr' };
}

/** What the account endpoints refuse with (gochat-server docs/ACCOUNT_AUTH.md). */
const REFUSALS: Partial<Record<string, Key>> = {
  invalid_code: 'connect.error.codeWrong',
  code_expired: 'connect.error.codeExpired',
  too_many_attempts: 'connect.error.codeAttempts',
  password_required: 'connect.error.emailUnverified',
  account_disabled: 'connect.error.accountDisabled',
  account_not_found: 'connect.error.noAccount', // Only with this code: a plain 404 says nothing about the account.
  delivery_failed: 'connect.error.notSent',
  invalid_request: 'connect.error.emailFormat',
};

/** Map any connect failure to one line of copy from the proposal. */
export function connectError(error: unknown, view: ConnectView): string {
  if (error instanceof NetworkError) return t('connect.offline');
  if (error instanceof APIError) {
    if (error.status === 429) {
      if (!error.retryAfter) return t('connect.rateLimited');
      return error.retryAfter <= 90 ? t('connect.rateLimitedSeconds', { s: Math.ceil(error.retryAfter) }) : t('connect.rateLimitedMinutes', { min: Math.ceil(error.retryAfter / 60) });
    }
    if (/50 active connections/.test(error.detail)) return t('connect.error.limit');
    const refusal = REFUSALS[error.code];
    if (refusal) return t(refusal);
    if (view === 'token' && (error.status === 401 || error.status === 403)) return t('connect.error.tokenInvalid');
  }
  if (error instanceof UserError && ['connect.error.tokenFormat', 'connect.error.mode', 'connect.error.newAccount', 'connect.error.emailFormat', 'connect.error.codeFormat'].includes(error.key)) return error.text();
  if (error instanceof UserError && error.key === 'error.notBoth') return t('connect.error.mode');
  return t('connect.error.generic');
}

/** Ask for a sign-in code by email. The answer doesn't say whether the address has an account. */
export async function sendEmailCode(request: Requester, email: string, lang: Lang): Promise<void> {
  if (!looksLikeEmail(cleanEmail(email))) throw new UserError('connect.error.emailFormat');
  const sent = await request<{ ok?: boolean }>('/api/auth/email/send', '', 'POST', { email: cleanEmail(email), scene: 'login', locale: emailLocale(lang) });
  if (sent?.ok !== true) throw new UserError('error.unreadable', {}, 'Unsupported answer to sending a code.');
}

/** What connectWithEmail reports besides its result. */
export type EmailHooks = {
  /** False once the dialog was closed or moved on. */
  active?: () => boolean;
  /** A new connection may be left in the cloud: the server didn't confirm ending it, or its answer to creating one was lost. */
  unconfirmed?: () => void;
  /** The server accepted the code. It can't be used again, whatever happens next. */
  codeUsed?: () => void;
};

/**
 * Email + code → a new connection token with mode=both. The short-lived App
 * session token is used once to create the connection, then ended on the server
 * and dropped; it is never stored or logged. If connecting fails afterwards, or `active` turns
 * false, the fresh connection is revoked so it doesn't linger in the app.
 *
 * `existing_only`: an address without an account is refused (404
 * account_not_found) instead of getting a new, empty one. A server that doesn't
 * know the field creates it anyway and says `isNewUser`; then nothing is
 * connected.
 */
export async function connectWithEmail(request: Requester, email: string, code: string, name: string,
  connect: (token: string) => Promise<void>, { active = () => true, unconfirmed = () => {}, codeUsed = () => {} }: EmailHooks = {}): Promise<void> {
  email = cleanEmail(email); code = cleanCode(code);
  if (!looksLikeEmail(email)) throw new UserError('connect.error.emailFormat');
  if (!looksLikeCode(code)) throw new UserError('connect.error.codeFormat');
  const login = await request<{ token?: string; isNewUser?: boolean }>('/api/auth/email/login', '', 'POST', { email, code, existing_only: true });
  codeUsed();
  if (!login?.token) throw new UserError('error.unreadable', {}, 'Unsupported sign-in response.');
  const created = await createConnection(request, login.token, email, login.isNewUser === true, name, active, unconfirmed)
    // Ends this sign-in only, not the phone's or any connection. Nothing waits for it or depends on it.
    .finally(() => void request('/api/auth/logout', login.token!, 'POST').catch(() => {}));
  try {
    if (!active()) throw new Error('cancelled');
    await connect(created);
  }
  catch (error) {
    if (!await ended(request('/api/integrations/v1/connection', created, 'DELETE'))) unconfirmed();
    throw error;
  }
}

/** Uses the session token to create the connection; returns the connection's token. */
async function createConnection(request: Requester, session: string, email: string, isNewUser: boolean, name: string, active: () => boolean, unconfirmed: () => void): Promise<string> {
  if (isNewUser) throw new UserError('connect.error.newAccount', { email });
  if (!active()) throw new Error('cancelled');
  let created: { token?: string };
  try { created = await request<{ token?: string }>('/api/user/integrations', session, 'POST', { name, mode: 'both' }); }
  catch (error) {
    // Refused (4xx): nothing was created. No answer or a gateway error: it may have been.
    if (!(error instanceof APIError) || error.status >= 500 || error.status === 408) unconfirmed();
    throw error;
  }
  if (!created?.token || !TOKEN.test(created.token)) { unconfirmed(); throw new UserError('error.unreadable', {}, 'Unsupported connection response.'); }
  return created.token;
}

export async function connectWithToken(token: string, connect: (token: string) => Promise<void>): Promise<void> {
  if (!TOKEN.test(token.trim())) throw new UserError('connect.error.tokenFormat');
  await connect(token.trim());
}
