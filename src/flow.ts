import { UserError, t } from './i18n';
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

/** Map any connect failure to one line of copy from the proposal. */
export function connectError(error: unknown, view: ConnectView): string {
  if (error instanceof NetworkError) return t('connect.offline');
  if (error instanceof APIError) {
    if (error.status === 429) return t('connect.rateLimited');
    if (/50 active connections/.test(error.detail)) return t('connect.error.limit');
    if (error.status === 401 || error.status === 403) return t(view === 'token' ? 'connect.error.tokenInvalid' : 'connect.error.credentials');
  }
  if (error instanceof UserError && (error.key === 'connect.error.tokenFormat' || error.key === 'connect.error.mode')) return error.text();
  if (error instanceof UserError && error.key === 'error.notBoth') return t('connect.error.mode');
  return t('connect.error.generic');
}

/**
 * Email + password → a new connection token with mode=both. The password is
 * only sent to /api/auth/login; the short-lived App session token is used once
 * to create the connection and then dropped. If connecting fails afterwards,
 * or `active` turns false (the dialog was closed or switched), the fresh
 * connection is revoked so it doesn't linger in the app. `unconfirmed` is
 * called when a new connection may be left in the cloud: the server didn't
 * confirm the revocation, or its answer to creating one was lost.
 */
export async function connectWithEmail(request: Requester, email: string, password: string, name: string,
  connect: (token: string) => Promise<void>, active: () => boolean = () => true, unconfirmed: () => void = () => {}): Promise<void> {
  if (!email.trim() || !password) throw new APIError(401);
  let login: { token?: string };
  try { login = await request<{ token?: string }>('/api/auth/login', '', 'POST', { email: email.trim(), password }); }
  catch (error) { throw error instanceof APIError && error.status === 400 ? new APIError(401) : error; }
  if (!login?.token) throw new APIError(401);
  if (!active()) throw new Error('cancelled');
  let created: { token?: string };
  try { created = await request<{ token?: string }>('/api/user/integrations', login.token, 'POST', { name, mode: 'both' }); }
  catch (error) {
    // Refused (4xx): nothing was created. No answer or a gateway error: it may have been.
    if (!(error instanceof APIError) || error.status >= 500 || error.status === 408) unconfirmed();
    throw error;
  }
  if (!created?.token || !TOKEN.test(created.token)) { unconfirmed(); throw new UserError('error.unreadable', {}, 'Unsupported connection response.'); }
  try {
    if (!active()) throw new Error('cancelled');
    await connect(created.token);
  }
  catch (error) {
    if (!await ended(request('/api/integrations/v1/connection', created.token, 'DELETE'))) unconfirmed();
    throw error;
  }
}

export async function connectWithToken(token: string, connect: (token: string) => Promise<void>): Promise<void> {
  if (!TOKEN.test(token.trim())) throw new UserError('connect.error.tokenFormat');
  await connect(token.trim());
}
