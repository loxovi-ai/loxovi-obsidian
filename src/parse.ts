import { UserError } from './i18n';
import type { ActionItem, Recording, Segment } from './render';

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** A JSON value as text: strings as they are, numbers and booleans as String() gives them, anything else ''. */
export function asText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  return '';
}

/** Keep only well-formed segments; an empty or missing list means "fall back to plain text". */
export function parseSegments(value: unknown): Segment[] {
  if (!Array.isArray(value)) return [];
  const out: Segment[] = [];
  for (const raw of value) {
    if (!isObject(raw) || typeof raw.text !== 'string' || !Number.isFinite(raw.start_ms)) continue;
    const index = Number.isInteger(raw.speaker_index) && (raw.speaker_index as number) > 0 ? raw.speaker_index as number : 0;
    out.push({
      speaker: typeof raw.speaker === 'string' ? raw.speaker : '',
      speaker_index: index,
      speaker_name: index && typeof raw.speaker_name === 'string' ? raw.speaker_name : '',
      start_ms: Math.max(0, raw.start_ms as number),
      end_ms: Number.isFinite(raw.end_ms) ? raw.end_ms as number : raw.start_ms as number,
      text: raw.text,
    });
  }
  return out;
}

/** Validate GET /recordings/:id?mode=both&transcript_meta=omit. */
export function parseRecording(raw: unknown, id: string): Recording {
  if (!isObject(raw) || raw.id !== id || typeof raw.ready !== 'boolean' || typeof raw.revision !== 'string' ||
    typeof raw.title !== 'string' || !Number.isFinite(raw.duration_seconds) || typeof raw.created_at !== 'string') throw new UserError('error.unreadable', {}, 'Unsupported recording response.');
  if (raw.mode !== 'both') throw new UserError('error.notBoth', {}, 'This connection cannot read both summaries and transcripts.');
  const record: Recording = {
    id, title: raw.title, created_at: raw.created_at, revision: raw.revision, ready: raw.ready, mode: raw.mode,
    status: asText(raw.status), summary_state: asText(raw.summary_state), duration_seconds: raw.duration_seconds as number,
  };
  if (!raw.ready) return record;
  if (typeof raw.summary !== 'string' && typeof raw.transcript !== 'string') throw new UserError('error.unreadable', {}, 'Ready recording is missing content.');
  record.summary = typeof raw.summary === 'string' ? raw.summary : '';
  record.transcript = typeof raw.transcript === 'string' ? raw.transcript : '';
  record.transcript_segments = parseSegments(raw.transcript_segments);
  const meta = isObject(raw.summary_meta) ? raw.summary_meta : undefined;
  const items = Array.isArray(meta?.action_items) ? meta.action_items as unknown[] : [];
  record.summary_meta = { action_items: items.filter((i): i is ActionItem => isObject(i) && typeof i.text === 'string')
    .map(i => ({ text: i.text, owner: typeof i.owner === 'string' ? i.owner : undefined, due: typeof i.due === 'string' ? i.due : undefined })) };
  return record;
}
