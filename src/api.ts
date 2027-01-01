import { requestUrl } from 'obsidian';
import { UserError } from './i18n';
import { API, APIError, ChangePage, Connection, NetworkError, Recording, apiOrigin } from './sync';
import { asText, parseRecording } from './parse';
import { Listed, parseListPage } from './range';

const DEFAULT_TIMEOUT = 30_000;
/** Full transcripts can be several hundred KB; phones on mobile data need longer. */
const CONTENT_TIMEOUT = 60_000;

export async function request<T>(origin: string, path: string, token = '', method = 'GET', body?: unknown, timeout = DEFAULT_TIMEOUT): Promise<T> {
  let timer: number | undefined;
  let response;
  try {
    const pending = requestUrl({ url: apiOrigin(origin) + path, method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body), throw: false });
    response = await Promise.race([pending, new Promise<never>((_, reject) => {
      timer = window.setTimeout(() => reject(new NetworkError('timeout')), timeout);
    })]);
  } catch (error) {
    throw error instanceof NetworkError ? error : new NetworkError(error instanceof Error ? error.message : 'network');
  } finally { if (timer !== undefined) window.clearTimeout(timer); }
  if (response.status < 200 || response.status >= 300) {
    let error: unknown;
    try { error = (response.json as { error?: unknown } | null)?.error; } catch { /* not JSON */ }
    const { code, retryAfter } = (error && typeof error === 'object' ? error : {}) as { code?: unknown; retryAfter?: unknown };
    throw new APIError(response.status, asText(error), asText(code), typeof retryAfter === 'number' && retryAfter > 0 ? retryAfter : undefined);
  }
  if (response.status === 204) return undefined as T;
  // Only a 204 may come back as undefined: `ended` takes that as the server's confirmation.
  const json = response.json as T | undefined;
  if (json === undefined) throw new APIError(response.status);
  return json;
}

export function assertConnection(value: Connection): Connection {
  if (!value || typeof value.id !== 'string' || typeof value.user_id !== 'string' || typeof value.mode !== 'string' || !Number.isFinite(Date.parse(value.expires_at))) throw new UserError('error.unreadable', {}, 'Unsupported loxovi connection response.');
  return value;
}

export class Client implements API {
  constructor(public origin: string, private token: string) {}
  async me(): Promise<Connection> { return assertConnection(await request<Connection>(this.origin, '/api/integrations/v1/me', this.token)); }
  async changes(cursor: string, limit = 100): Promise<ChangePage> {
    const page = await request<ChangePage>(this.origin, `/api/integrations/v1/changes?cursor=${encodeURIComponent(cursor)}&limit=${limit}`, this.token);
    if (!page || !Array.isArray(page.changes) || typeof page.has_more !== 'boolean' || typeof page.next_cursor !== 'string') throw new UserError('error.unreadable', {}, 'Unsupported change feed response.');
    let previous = BigInt(cursor);
    for (const item of page.changes) {
      if (typeof item.cursor !== 'string' || !/^[1-9]\d*$/.test(item.cursor) || typeof item.recording_id !== 'string' || !['upsert', 'deleted'].includes(item.kind) || BigInt(item.cursor) <= previous) throw new UserError('error.unreadable', {}, 'Invalid change order; synchronization paused for this attempt.');
      previous = BigInt(item.cursor);
    }
    if (page.next_cursor !== previous.toString() || (page.has_more && !page.changes.length)) throw new UserError('error.unreadable', {}, 'Invalid change cursor.');
    return page;
  }
  async content(id: string): Promise<Recording | null> {
    try {
      const raw = await request<unknown>(this.origin, `/api/integrations/v1/recordings/${encodeURIComponent(id)}?mode=both&transcript_meta=omit`, this.token, 'GET', undefined, CONTENT_TIMEOUT);
      return parseRecording(raw, id);
    } catch (error) { if (error instanceof APIError && error.status === 404) return null; throw error; }
  }
  /**
   * Every recording's metadata (GET /recordings, 200 per page, no summary or
   * transcript text). `deadline` bounds the whole listing (count timeout).
   * `gone` is checked before every page: an unloaded plugin asks for no more.
   */
  async list(deadline = Infinity, gone: () => boolean = () => false): Promise<Listed[]> {
    const out: Listed[] = [];
    let cursor = '';
    for (let page = 0; page < 1000; page++) {
      if (gone()) throw new Error('unloaded');
      const left = deadline - Date.now();
      if (left <= 0) throw new NetworkError('timeout');
      const raw = await request<unknown>(this.origin, `/api/integrations/v1/recordings?limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, this.token, 'GET', undefined, Math.min(DEFAULT_TIMEOUT, left));
      const { items, next } = parseListPage(raw);
      out.push(...items);
      if (!next || next === cursor) return out;
      cursor = next;
    }
    throw new UserError('error.unreadable', {}, 'Unsupported recording list response.');
  }
  /** The server's answer, for `ended`. */
  revoke(): Promise<unknown> { return request(this.origin, '/api/integrations/v1/connection', this.token, 'DELETE'); }
}
