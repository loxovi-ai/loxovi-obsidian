import { Lang, UserError, t } from './i18n';
import { Files, WriteResult, digest, writeNote } from './notes';
import { accountOrigin } from './origin';
import { NoteContext, Recording, hasTranscript, renderSummary, renderTranscript } from './render';

export type { Recording } from './render';
export type Connection = { id: string; user_id: string; name: string; mode: string; expires_at: string };
export type Change = { cursor: string; recording_id: string; revision: string; kind: 'upsert' | 'deleted' };
export type ChangePage = { changes: Change[]; next_cursor: string; has_more: boolean };

/**
 * How the loxovi service itself refuses a connection: these exact `error`
 * texts, with no code (gochat-server internal/store/integration_store.go).
 * 401 covers expired, revoked and unknown tokens and disabled accounts; 403 a
 * connection that may not read both contents. Proxies, firewalls and sign-in
 * pages answer 401/403 too, but not with these texts.
 */
const REJECTED: Partial<Record<number, string>> = {
  401: 'invalid, expired or revoked integration token',
  403: 'connection does not allow this content mode',
};

export class APIError extends Error {
  /**
   * `detail`: the connection endpoints' plain `error` text. `code` and
   * `retryAfter` (seconds): from the account endpoints' `error` object.
   */
  constructor(public status: number, public detail = '', public code = '', public retryAfter?: number) { super(`loxovi request failed (${status}).`); }
  /** The service refused this connection for good. Any other 401/403 may pass, so it is retried. */
  get rejected(): boolean { return REJECTED[this.status] === this.detail; }
}
export class NetworkError extends Error {}

/**
 * Whether the service confirmed that a connection has ended: its 204 (the only
 * answer `request` returns as undefined), or its own word that the token is no
 * longer valid. After anything else the connection may still be active.
 */
export async function ended(answer: Promise<unknown>): Promise<boolean> {
  try { return await answer === undefined; } catch (error) { return error instanceof APIError && error.status === 401 && error.rejected; }
}

/** One line of user-facing text for an error, in the current language (design §5 "报错"). */
export function errorText(error: unknown): string {
  if (error instanceof UserError) return error.text();
  if (error instanceof APIError) return !error.rejected ? t('error.requestFailed', { status: error.status }) : t(error.status === 401 ? 'error.expired' : 'error.forbidden');
  if (error instanceof NetworkError) return t('connect.offline');
  return error instanceof Error ? error.message : String(error);
}

export interface API { changes(cursor: string, limit?: number): Promise<ChangePage>; content(id: string): Promise<Recording | null> }

/** Errors that stop a run (retry later as a whole) rather than skipping one recording. */
export function stopsRun(error: unknown): boolean {
  return error instanceof NetworkError || (error instanceof APIError && error.status !== 404 && (error.status >= 500 || [401, 403, 408, 429].includes(error.status)));
}

/**
 * Sync range for incremental sync: recordings created before `from` are
 * neither created nor updated (R3). `known` maps IDs to creation times from
 * the last recordings list, so out-of-range changes are skipped without
 * downloading them.
 */
export type Scope = { from: number | null; known?: ReadonlyMap<string, number> };
export const createdAt = (r: Pick<Recording, 'created_at'>) => Date.parse(r.created_at);

export type Settings = {
  folder: string; timezone: string; origin: string; userID: string; device: string; lang: Lang;
  /** Address the account folder is named after, when it isn't accountOrigin(origin). */
  folderOrigin?: string;
};
/**
 * cursor: change feed position. retry: recordings whose history download
 * failed; the next incremental sync tries them again.
 */
export type SyncState = { cursor: string; lastSuccess?: string; retry?: string[] };
export const freshState = (): SyncState => ({ cursor: '0' });

export function safeFolder(value: string): string {
  const path = value.trim().replace(/\/+$/, '');
  // eslint-disable-next-line no-control-regex -- control characters are rejected on purpose: they can't be in folder names.
  if (!path || path.length > 180 || path.split('/').some(part => !part || part === '.' || part === '..' || part.startsWith('.') || /[\\:*?"<>|\x00-\x1f]/.test(part) || /[. ]$/.test(part))) throw new Error('folder');
  return path;
}
export function apiOrigin(value: string): string {
  const url = new URL(value);
  if (url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) throw new UserError('error.serverAddress', {}, 'Use the API origin without a path, password or query.');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) throw new UserError('error.serverAddress', {}, 'HTTPS is required except for local development.');
  return url.origin;
}

export type Paths = { summary: string; transcript: string; summaryBase: string; transcriptBase: string };
export async function notePaths(r: Pick<Recording, 'id' | 'created_at'>, s: Pick<Settings, 'folder' | 'origin' | 'userID' | 'folderOrigin'>): Promise<Paths> {
  const created = new Date(r.created_at);
  if (!Number.isFinite(created.getTime())) throw new UserError('error.badDate', {}, 'Recording has an invalid creation date.');
  const month = created.toISOString().slice(0, 7); // UTC: stable across timezone changes.
  const account = (await digest(`${s.folderOrigin ?? accountOrigin(s.origin)}\n${s.userID}`)).slice(0, 16);
  const id = /^[A-Za-z0-9_-]{1,100}$/.test(r.id) ? r.id : (await digest(r.id)).slice(0, 32);
  const dir = `${safeFolder(s.folder)}/${account}/${month}`;
  return { summary: `${dir}/${id}.md`, transcript: `${dir}/${id}.transcript.md`, summaryBase: id, transcriptBase: `${id}.transcript` };
}

export type Written = (kind: 'summary' | 'transcript', path: string, result: WriteResult, r: Recording) => void;

/** Write both notes of one recording. Returns the number of conflict copies made. */
export async function writeRecording(files: Files, r: Recording, s: Settings, force = false, written?: Written): Promise<number> {
  const paths = await notePaths(r, s);
  const ctx: NoteContext = { lang: s.lang, timezone: s.timezone, origin: s.origin, account: s.userID, device: s.device,
    summaryBase: paths.summaryBase, transcriptBase: paths.transcriptBase };
  const myNotes = t('note.myNotes', {}, s.lang);
  let conflicts = 0;
  const one = async (kind: 'summary' | 'transcript', path: string, body: string) => {
    const result = await writeNote(files, path, body, { myNotes, force });
    if (result === 'conflict') conflicts++;
    written?.(kind, path, result, r);
  };
  await one('summary', paths.summary, renderSummary(r, ctx));
  if (hasTranscript(r)) await one('transcript', paths.transcript, renderTranscript(r, ctx));
  return conflicts;
}

export type Progress = { done: number; total?: number };
export type Hooks = {
  progress?: (p: Progress) => void;
  /** Recording IDs queued in this run but not yet written. */
  pending?: (ids: ReadonlySet<string>) => void;
  written?: Written;
};

const yieldToUI = () => new Promise<void>(resolve => window.setTimeout(resolve, 0));

export class SyncEngine {
  private running = false;
  cancelled = false;
  constructor(private api: API, private files: Files, private settings: Settings,
    public state: SyncState, private persist: (state: SyncState) => Promise<void>, private hooks: Hooks = {},
    private scope: Scope = { from: null }) {}

  private outOfRange(created: number | undefined): boolean {
    return this.scope.from !== null && created !== undefined && Number.isFinite(created) && created < this.scope.from;
  }

  /** Download one recording and write it when it is ready and in range. */
  private async fetchAndWrite(id: string): Promise<number> {
    if (this.outOfRange(this.scope.known?.get(id))) return 0;
    const record = await this.api.content(id);
    if (!record?.ready || this.outOfRange(createdAt(record))) return 0;
    return writeRecording(this.files, record, this.settings, false, this.hooks.written);
  }

  /** Retry recordings a history job could not download. Network errors stop the run as usual. */
  private async retryFailed(): Promise<number> {
    let conflicts = 0;
    for (const id of [...this.state.retry ?? []]) {
      if (this.cancelled) return conflicts;
      try { conflicts += await this.fetchAndWrite(id); } catch (error) { if (stopsRun(error)) throw error; continue; }
      const next = { ...this.state, retry: (this.state.retry ?? []).filter(x => x !== id) };
      await this.persist(next); this.state = next;
    }
    return conflicts;
  }

  async sync(): Promise<{ more: boolean; conflicts: number }> {
    if (this.running) return { more: false, conflicts: 0 };
    this.running = true;
    let conflicts = 0, done = 0;
    const pending = new Set<string>();
    try {
      conflicts += await this.retryFailed();
      for (let batch = 0; batch < 20 && !this.cancelled; batch++) {
        const page = await this.api.changes(this.state.cursor);
        // Every edit of a recording is its own entry in the feed; within a
        // page only the last entry per recording is downloaded.
        const last = new Map<string, number>();
        page.changes.forEach((c, i) => last.set(c.recording_id, i));
        const total = page.has_more ? undefined : done + last.size;
        pending.clear();
        for (const c of page.changes) if (c.kind === 'upsert') pending.add(c.recording_id);
        this.hooks.pending?.(pending);
        this.hooks.progress?.({ done, total });
        for (const [i, change] of page.changes.entries()) {
          if (this.cancelled) return { more: false, conflicts };
          const latest = last.get(change.recording_id) === i;
          if (change.kind === 'upsert' && latest) {
            conflicts += await this.fetchAndWrite(change.recording_id);
            if (this.cancelled) return { more: false, conflicts };
          }
          // Cloud deletions keep local notes (D8).
          const next = { ...this.state, cursor: change.cursor };
          await this.persist(next); // A failed save leaves the old in-memory cursor too.
          this.state = next;
          if (latest) {
            pending.delete(change.recording_id);
            this.hooks.pending?.(pending);
            this.hooks.progress?.({ done: ++done, total });
            await yieldToUI();
          }
        }
        if (!page.has_more) {
          const next: SyncState = { ...this.state, lastSuccess: new Date().toISOString() };
          await this.persist(next); this.state = next;
          return { more: false, conflicts };
        }
      }
      return { more: !this.cancelled, conflicts };
    } finally {
      this.running = false;
      pending.clear(); this.hooks.pending?.(pending);
    }
  }
}

/**
 * Move the cursor to the end of the change feed without downloading
 * anything (H0). Used before a list-driven first sync: the list is read
 * after this, so nothing created in between is missed.
 */
export async function fastForward(api: API, cursor: string, cancelled: () => boolean = () => false): Promise<string> {
  for (let page = 0; page < 100_000; page++) {
    if (cancelled()) return cursor;
    const result = await api.changes(cursor, 200);
    cursor = result.next_cursor;
    if (!result.has_more) return cursor;
  }
  return cursor;
}
