import { Lang, t } from './i18n';

// Note text must be byte-identical for the same input on every device and
// runtime, so month and weekday names come from fixed tables rather than ICU.
const EN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const EN_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const ZH_DAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export type Parts = { year: number; month: number; day: number; hour: number; minute: number; second: number; weekday: number };

export function zonedParts(value: Date | number, timezone: string): Parts {
  const date = new Date(value);
  const out: Record<string, string> = {};
  for (const part of new Intl.DateTimeFormat('en-US', {
    timeZone: timezone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', second: 'numeric', weekday: 'short',
  }).formatToParts(date)) out[part.type] = part.value;
  return {
    year: Number(out.year), month: Number(out.month), day: Number(out.day),
    hour: Number(out.hour) % 24, minute: Number(out.minute), second: Number(out.second),
    weekday: EN_DAYS.indexOf(out.weekday),
  };
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

/** ISO 8601 local time with offset, e.g. 2026-12-18T10:15:00+08:00. */
export function isoWithOffset(value: Date | number, timezone: string): string {
  const date = new Date(value);
  const p = zonedParts(date, timezone);
  const local = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const offset = Math.round((local - Math.floor(date.getTime() / 1000) * 1000) / 60_000);
  const sign = offset < 0 ? '-' : '+';
  const abs = Math.abs(offset);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/**
 * Duration written into notes: 40 秒 / 45 分钟 / 1 小时 8 分; 40 sec / 45 min / 1 hr 8 min.
 * Part of the note bytes: don't change (existing notes would differ on rewrite).
 */
export function formatDuration(seconds: number, lang: Lang): string {
  const total = Math.max(0, Math.round(Number.isFinite(seconds) ? seconds : 0));
  if (total < 60) return lang === 'zh' ? `${total} 秒` : `${total} sec`;
  const minutes = Math.round(total / 60);
  const h = Math.floor(minutes / 60), m = minutes % 60;
  if (!h) return lang === 'zh' ? `${m} 分钟` : `${m} min`;
  if (lang === 'zh') return m ? `${h} 小时 ${m} 分` : `${h} 小时`;
  return m ? `${h} hr ${m} min` : `${h} hr`;
}

/** Duration in the interface (design §5 obsidian.duration.*): 40 s / 45 min / 1 h 8 min; no "about". */
export function uiDuration(seconds: number, lang: Lang): string {
  const total = Math.max(0, Math.round(Number.isFinite(seconds) ? seconds : 0));
  if (total < 60) return t('duration.seconds', { n: total }, lang);
  const minutes = Math.round(total / 60);
  const h = Math.floor(minutes / 60), m = minutes % 60;
  if (!h) return t('duration.minutes', { n: m }, lang);
  return m ? t('duration.hoursMinutes', { h, m }, lang) : t('duration.hours', { h }, lang);
}

const clockText = (p: Parts) => `${pad(p.hour)}:${pad(p.minute)}`;
export function monthDay(p: Pick<Parts, 'month' | 'day'>, lang: Lang): string {
  return lang === 'zh' ? `${p.month}月${p.day}日` : `${EN_MONTHS[p.month - 1]} ${p.day}`;
}
export function weekdayName(weekday: number, lang: Lang): string {
  return (lang === 'zh' ? ZH_DAYS : EN_DAYS)[weekday] ?? '';
}

/** Summary header: 12月18日 周四 10:15 · Thu, Dec 18, 10:15. No year, no zone name. */
export function summaryDate(value: Date | number, timezone: string, lang: Lang): string {
  const p = zonedParts(value, timezone);
  return lang === 'zh' ? `${monthDay(p, lang)} ${weekdayName(p.weekday, lang)} ${clockText(p)}`
    : `${weekdayName(p.weekday, lang)}, ${monthDay(p, lang)}, ${clockText(p)}`;
}
/** Transcript header: 12月18日 10:15 · Dec 18, 10:15. */
export function transcriptDate(value: Date | number, timezone: string, lang: Lang): string {
  const p = zonedParts(value, timezone);
  return lang === 'zh' ? `${monthDay(p, lang)} ${clockText(p)}` : `${monthDay(p, lang)}, ${clockText(p)}`;
}

/** Action-item due dates: ISO dates become 12月19日 / Dec 19; anything else is kept. */
export function dueDate(value: string, lang: Lang): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  if (!match) return value.trim();
  return monthDay({ month: Number(match[2]), day: Number(match[3]) }, lang);
}

/** Offsets inside a recording: mm:ss under an hour, h:mm:ss for the whole note otherwise. */
export function offsetClock(ms: number, long: boolean): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600), m = Math.floor(total / 60) % 60, s = total % 60;
  return long ? `${h}:${pad(m)}:${pad(s)}` : `${pad(Math.floor(total / 60))}:${pad(s)}`;
}

// ---- Panel (uses "now", so never written into notes) ----

export type Group = 'today' | 'yesterday' | 'thisWeek' | 'earlier';
const dayNumber = (p: Parts) => Math.floor(Date.UTC(p.year, p.month - 1, p.day) / 86_400_000);

/** First day of the week, 0 = Sunday. Uses Intl week data when present. */
export function weekStart(locale: string, lang: Lang): number {
  try {
    const info = (new Intl.Locale(locale) as unknown as { weekInfo?: { firstDay: number }; getWeekInfo?: () => { firstDay: number } });
    const first = info.getWeekInfo?.().firstDay ?? info.weekInfo?.firstDay;
    if (first) return first % 7;
  } catch { /* fall through */ }
  return lang === 'zh' ? 1 : 0;
}

export function groupOf(value: number, now: number, timezone: string, firstDay: number): Group {
  const today = zonedParts(now, timezone);
  const diff = dayNumber(today) - dayNumber(zonedParts(value, timezone));
  if (diff <= 0) return 'today';
  if (diff === 1) return 'yesterday';
  const sinceStart = (today.weekday - firstDay + 7) % 7;
  return diff <= sinceStart ? 'thisWeek' : 'earlier';
}

/** Today / yesterday 10:15; this week 周二 20:30; earlier 12月8日 (year added when different). */
export function panelTime(value: number, now: number, timezone: string, lang: Lang, firstDay: number): string {
  const p = zonedParts(value, timezone);
  const group = groupOf(value, now, timezone, firstDay);
  if (group === 'today' || group === 'yesterday') return clockText(p);
  if (group === 'thisWeek') return `${weekdayName(p.weekday, lang)} ${clockText(p)}`;
  const sameYear = zonedParts(now, timezone).year === p.year;
  if (sameYear) return monthDay(p, lang);
  return lang === 'zh' ? `${p.year}年${monthDay(p, lang)}` : `${monthDay(p, lang)}, ${p.year}`;
}

export function relativeTime(then: number, now: number, lang: Lang): string {
  const seconds = Math.round((then - now) / 1000);
  const format = new Intl.RelativeTimeFormat(lang === 'zh' ? 'zh-CN' : 'en', { numeric: 'auto' });
  const abs = Math.abs(seconds);
  if (abs < 45) return t('time.justNow', {}, lang);
  if (abs < 3600) return format.format(Math.round(seconds / 60), 'minute');
  if (abs < 86_400) return format.format(Math.round(seconds / 3600), 'hour');
  return format.format(Math.round(seconds / 86_400), 'day');
}

export function speakerLabel(index: number, name: string, lang: Lang): string {
  return name.trim() || t('note.speakerN', { n: index }, lang);
}

/**
 * The `date` property: local wall-clock time without offset
 * (2026-12-18T10:15:00) so Obsidian recognises it as a date-time property.
 * The exact instant is kept in loxovi_created.
 */
export function localDateTime(value: Date | number, timezone: string): string {
  return isoWithOffset(value, timezone).slice(0, 19);
}
