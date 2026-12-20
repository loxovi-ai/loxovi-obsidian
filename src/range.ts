import { Lang, UserError, t } from './i18n';
import { monthDay, zonedParts } from './format';
import { asText } from './parse';

// Sync range (design: obsidian-sync-range, approved as 0.10.0). Pure logic,
// no Obsidian imports, so the counting and queue rules are unit-tested.

/**
 * d7 / d30 / m3 / from / all are the dialog's choices. `later` is "Not now":
 * nothing before the moment of connecting is synced until the user picks a range.
 */
export type Preset = 'd7' | 'd30' | 'm3' | 'all' | 'from' | 'later';
/** `from` is a UTC instant; null means everything. Presets are resolved to a date when chosen and never roll. */
export type Range = { preset: Preset; from: number | null; chosenAt: number };

/** One item of GET /api/integrations/v1/recordings (metadata only). */
export type Listed = { id: string; created: number; ready: boolean; revision: number };

/** Up to this many processed recordings, "Everything" is the default (owner decision Q1). */
export const ALL_BY_DEFAULT_MAX = 100;
/** Placeholder speed until the plugin has measured its own (one content request + two notes). */
export const SECONDS_PER_ITEM_DESKTOP = 0.5;
export const PHONE_FACTOR = 2;
/** Counting that takes longer than this is shown as failed ("—"); syncing can still start. */
export const COUNT_TIMEOUT_MS = 15_000;

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Validate one page of the metadata list. Items with an unreadable date are kept as created 0 (oldest). */
export function parseListPage(raw: unknown): { items: Listed[]; next: string } {
  if (!isObject(raw) || !Array.isArray(raw.recordings) || typeof (raw.next_cursor ?? '') !== 'string') throw new UserError('error.unreadable', {}, 'Unsupported recording list response.');
  const items: Listed[] = [];
  for (const r of raw.recordings) {
    if (!isObject(r) || typeof r.id !== 'string' || !r.id) continue;
    const created = Date.parse(asText(r.created_at));
    items.push({ id: r.id, created: Number.isFinite(created) ? created : 0, ready: r.ready === true, revision: Number(r.revision) || 0 });
  }
  return { items, next: asText(raw.next_cursor) };
}

// ---- dates in the note timezone ----

/** Offset of `timezone` at instant `at`, in ms (local wall clock minus UTC). */
function offsetAt(at: number, timezone: string): number {
  const p = zonedParts(at, timezone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(at / 1000) * 1000;
}

/** UTC instant of local midnight on year/month/day (month 1-12; out-of-range values roll like Date.UTC). */
export function zonedMidnight(year: number, month: number, day: number, timezone: string): number {
  const wall = Date.UTC(year, month - 1, day);
  let at = wall;
  for (let i = 0; i < 3; i++) at = wall - offsetAt(at, timezone);
  return at;
}

export function dayStart(at: number, timezone: string): number {
  const p = zonedParts(at, timezone);
  return zonedMidnight(p.year, p.month, p.day, timezone);
}

/** "YYYY-MM-DD" of an instant in the note timezone (for <input type="date">). */
export function dayKey(at: number, timezone: string): string {
  const p = zonedParts(at, timezone);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/** Local midnight of a "YYYY-MM-DD" value; NaN when it isn't a date. */
export function fromDayKey(value: string, timezone: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return m ? zonedMidnight(Number(m[1]), Number(m[2]), Number(m[3]), timezone) : NaN;
}

const daysIn = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/** Resolve a preset to its start (local midnight) on the day it is confirmed. */
export function presetFrom(preset: Preset, now: number, timezone: string): number | null {
  const p = zonedParts(now, timezone);
  switch (preset) {
    case 'all': return null;
    case 'd7': return zonedMidnight(p.year, p.month, p.day - 7, timezone);
    case 'd30': return zonedMidnight(p.year, p.month, p.day - 30, timezone);
    case 'm3': {
      const first = new Date(Date.UTC(p.year, p.month - 1 - 3, 1));
      const year = first.getUTCFullYear(), month = first.getUTCMonth() + 1;
      return zonedMidnight(year, month, Math.min(p.day, daysIn(year, month)), timezone);
    }
    case 'later': return now;
    case 'from': return dayStart(now, timezone);
  }
}

export const defaultPreset = (readyTotal: number): Preset => readyTotal <= ALL_BY_DEFAULT_MAX ? 'all' : 'd30';

export const inRange = (created: number, from: number | null) => from === null || created >= from;

/** Processed recordings at or after `from` (exact: the list has every recording's time). */
export function countFrom(list: Listed[], from: number | null): number {
  let n = 0;
  for (const r of list) if (r.ready && inRange(r.created, from)) n++;
  return n;
}

export type Month = { year: number; month: number; start: number; count: number; synced: number };

/** Months from the newest recording back to the oldest (empty months included), with how many fall in range. */
export function months(list: Listed[], from: number | null, timezone: string): Month[] {
  const ready = list.filter(r => r.ready);
  if (!ready.length) return [];
  const key = (y: number, m: number) => y * 12 + (m - 1);
  const counts = new Map<number, { count: number; synced: number }>();
  let newest = -Infinity, oldest = Infinity;
  for (const r of ready) {
    const p = zonedParts(r.created, timezone);
    const k = key(p.year, p.month);
    newest = Math.max(newest, k); oldest = Math.min(oldest, k);
    const c = counts.get(k) ?? { count: 0, synced: 0 };
    c.count++; if (inRange(r.created, from)) c.synced++;
    counts.set(k, c);
  }
  const out: Month[] = [];
  for (let k = newest; k >= oldest; k--) {
    const year = Math.floor(k / 12), month = k % 12 + 1;
    const c = counts.get(k) ?? { count: 0, synced: 0 };
    out.push({ year, month, start: zonedMidnight(year, month, 1, timezone), ...c });
  }
  return out;
}

/** Seconds to sync `n` recordings. `perItem` is the measured speed when known. */
export function etaSeconds(n: number, phone: boolean, perItem?: number): number {
  const each = perItem && Number.isFinite(perItem) && perItem > 0 ? perItem : SECONDS_PER_ITEM_DESKTOP * (phone ? PHONE_FACTOR : 1);
  return Math.max(0, n) * each;
}

/** 不到 1 分钟 / 约 3 分钟 / 约 1.5 小时 (minutes rounded up; hours to the half hour). */
export function etaText(seconds: number, lang: Lang): string {
  if (seconds < 60) return t('duration.underOneMinute', {}, lang);
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return t('duration.aboutMinutes', { n: minutes }, lang);
  return t('duration.aboutHours', { n: Math.ceil(minutes / 30) / 2 }, lang);
}

/** 11月19日 / Nov 19, with the year when it isn't this year. */
export function rangeDate(at: number, now: number, timezone: string, lang: Lang): string {
  const p = zonedParts(at, timezone);
  const text = monthDay(p, lang);
  if (zonedParts(now, timezone).year === p.year) return text;
  return lang === 'zh' ? `${p.year}年${text}` : `${text}, ${p.year}`;
}

/** 2026年12月 / Dec 2026 for the first row of a year; 11月 / Nov otherwise. */
export function monthLabel(m: Pick<Month, 'year' | 'month'>, withYear: boolean, lang: Lang): string {
  const en = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m.month - 1];
  if (lang === 'zh') return withYear ? `${m.year}年${m.month}月` : `${m.month}月`;
  return withYear ? `${en} ${m.year}` : en;
}

export type QueueItem = { id: string; created: number };

/**
 * What a history job downloads: processed recordings in range, newest first,
 * one entry per recording. Without `force`, recordings whose summary note is
 * already at the listed revision are skipped (widening never downloads twice).
 */
export function buildQueue(list: Listed[], from: number | null, have: (id: string) => number | undefined, force = false): QueueItem[] {
  const seen = new Set<string>();
  const out: QueueItem[] = [];
  for (const r of list) {
    if (!r.ready || !inRange(r.created, from) || seen.has(r.id)) continue;
    seen.add(r.id);
    const revision = have(r.id);
    if (!force && revision !== undefined && revision >= r.revision) continue;
    out.push({ id: r.id, created: r.created });
  }
  return out.sort((a, b) => b.created - a.created || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
}

/** Widening, narrowing or no change, comparing range starts (null = everything). */
export function compareRange(current: number | null, next: number | null): 'wider' | 'narrower' | 'same' {
  if (current === next) return 'same';
  if (next === null) return 'wider';
  if (current === null) return 'narrower';
  return next < current ? 'wider' : 'narrower';
}

/**
 * Range for a writer that has none in data.json.
 * - legacy: the connection was made by 0.4 (which synced everything), so the
 *   vault already holds every recording: "Everything", nothing to download.
 * - otherwise (data.json not synced to this device, §6.8): from the day of the
 *   earliest loxovi note; no notes yet means "Not now".
 */
export function fallbackRange(legacy: boolean, earliest: number | undefined, now: number, tz: string): Range {
  if (legacy) return { preset: 'all', from: null, chosenAt: now };
  if (earliest !== undefined && Number.isFinite(earliest)) return { preset: 'from', from: dayStart(earliest, tz), chosenAt: now };
  return { preset: 'later', from: now, chosenAt: now };
}
