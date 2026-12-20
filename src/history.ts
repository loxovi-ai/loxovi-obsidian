import type { Files } from './notes';
import { API, Settings, Written, createdAt, stopsRun, writeRecording } from './sync';
import type { QueueItem } from './range';

/**
 * Downloading past recordings (design §11): the first sync after choosing a
 * range, adding older recordings, re-exporting, and filling in after taking
 * over as the writer. All work from one recordings list, newest first, one
 * request per recording — never the change feed.
 *
 * first / add show the progress card; reexport / fill only the status line.
 */
export type JobKind = 'first' | 'add' | 'reexport' | 'fill';
export type Job = {
  /** Identifies this job; a job replaced while running stops writing its progress. */
  key: string;
  kind: JobKind;
  /** Range start this job downloads (null = everything). */
  from: number | null;
  /** Range start before an "add" job, restored by "Stop here" when nothing was synced yet. */
  previousFrom?: number | null;
  /** False until the list has been read and the queue stored. */
  queued: boolean;
  /** Index of the next queue item; equals the number processed. */
  next: number;
  total: number;
  /** Recordings written (failures and skipped ones not counted). */
  written: number;
  failed: string[];
  paused: boolean;
  /** Creation time of the oldest recording processed so far ("Back to Nov 28"). */
  reached?: number;
};

export const newJob = (kind: JobKind, from: number | null, previousFrom?: number | null): Job =>
  ({ key: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, kind, from, previousFrom, queued: false, next: 0, total: 0, written: 0, failed: [], paused: false });

export const showsCard = (job: Job | undefined): boolean => !!job && (job.kind === 'first' || job.kind === 'add');

export type JobHooks = {
  persist: (job: Job) => Promise<void> | void;
  progress?: (job: Job) => void;
  written?: Written;
  /** Checked between recordings: pause, unload, or the run's time slice ended. */
  stop: () => boolean;
  /** Milliseconds one recording took (request + two notes). */
  timed?: (ms: number) => void;
};

/**
 * Process queue items from job.next. Network / server errors are thrown so the
 * caller retries the whole run with back-off; anything else marks that one
 * recording failed and moves on. Returns the job and whether it finished.
 */
export async function runJob(api: Pick<API, 'content'>, files: Files, settings: Settings, job: Job, queue: QueueItem[], hooks: JobHooks): Promise<{ job: Job; finished: boolean; conflicts: number }> {
  let conflicts = 0;
  const force = job.kind === 'reexport';
  while (job.next < queue.length) {
    if (hooks.stop()) return { job, finished: false, conflicts };
    const item = queue[job.next];
    const started = Date.now();
    let written = false, failed = false;
    try {
      const record = await api.content(item.id);
      // Not ready (still processing) or deleted meanwhile: the change feed brings it later.
      if (record?.ready && (job.from === null || !(createdAt(record) < job.from))) {
        conflicts += await writeRecording(files, record, settings, force, hooks.written);
        written = true;
      }
    } catch (error) {
      if (stopsRun(error)) throw error;
      failed = true;
    }
    job = {
      ...job, next: job.next + 1, written: job.written + (written ? 1 : 0),
      failed: failed ? [...job.failed, item.id] : job.failed,
      reached: job.reached === undefined ? item.created : Math.min(job.reached, item.created),
    };
    await hooks.persist(job);
    hooks.timed?.(Date.now() - started);
    hooks.progress?.(job);
  }
  return { job, finished: true, conflicts };
}

/** Measured seconds per recording (active time only); undefined until a few have been timed. */
export class Speed {
  private total = 0;
  private count = 0;
  add(ms: number): void { this.total += ms; this.count++; }
  perItem(): number | undefined { return this.count >= 3 ? this.total / 1000 / this.count : undefined; }
  get samples(): number { return this.count; }
}
