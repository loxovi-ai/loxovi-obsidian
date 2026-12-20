import { t } from './i18n';

export const SYSTEM_TIMEZONE = 'system';

export function resolveTimezone(preference: string, system = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'): string {
  const timezone = preference === SYSTEM_TIMEZONE ? system : preference;
  // Validate IANA identifiers using the same runtime that formats the dates.
  new Intl.DateTimeFormat(undefined, { timeZone: timezone }).format();
  return timezone;
}

export function formatDateTime(value: string | number | Date, preference: string, locale?: string): string {
  return new Intl.DateTimeFormat(locale, {
    timeZone: resolveTimezone(preference), year: 'numeric', month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit', timeZoneName: 'shortOffset',
  }).format(new Date(value));
}

export function formatClock(value: Date, preference: string): string {
  return new Intl.DateTimeFormat(undefined, {
    timeZone: resolveTimezone(preference), hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'shortOffset',
  }).format(value);
}

/**
 * Cities by time zone (design §4, obsidian.city.*): English, Chinese and extra
 * search words. The settings button and the picker use this one table.
 */
const CITIES: Record<string, { en: string; zh: string; also?: string[] }> = {
  'Asia/Shanghai': { en: 'Shanghai', zh: '上海', also: ['Beijing', '北京', 'China', '中国'] },
  'Asia/Chongqing': { en: 'Chongqing', zh: '重庆' },
  'Asia/Hong_Kong': { en: 'Hong Kong', zh: '香港' },
  'Asia/Taipei': { en: 'Taipei', zh: '台北' },
  'Asia/Singapore': { en: 'Singapore', zh: '新加坡' },
  'Asia/Tokyo': { en: 'Tokyo', zh: '东京', also: ['Japan', '日本'] },
  'Asia/Seoul': { en: 'Seoul', zh: '首尔', also: ['Korea', '韩国'] },
  'Asia/Kolkata': { en: 'Kolkata', zh: '加尔各答', also: ['India', '印度'] },
  'Asia/Calcutta': { en: 'Kolkata', zh: '加尔各答', also: ['India', '印度'] },
  'Asia/Dubai': { en: 'Dubai', zh: '迪拜' },
  'America/New_York': { en: 'New York', zh: '纽约' },
  'America/Los_Angeles': { en: 'Los Angeles', zh: '洛杉矶' },
  'America/Chicago': { en: 'Chicago', zh: '芝加哥' },
  'Europe/London': { en: 'London', zh: '伦敦' },
  'Europe/Berlin': { en: 'Berlin', zh: '柏林' },
  'Europe/Paris': { en: 'Paris', zh: '巴黎' },
  'Australia/Sydney': { en: 'Sydney', zh: '悉尼' },
};
/** Listed right after "System" and UTC, in this order (Asia/Calcutta is an alias). */
const FEATURED = Object.keys(CITIES).filter(z => z !== 'Asia/Calcutta');

/** "Asia/Shanghai" → "上海" / "Shanghai"; zones not in the table: the last part of the ID in both languages. */
export function cityName(timezone: string, lang: 'en' | 'zh'): string {
  const city = CITIES[timezone];
  if (city) return city[lang];
  return (timezone.split('/').pop() || timezone).replaceAll('_', ' ');
}

/** One picker row: `city` in the interface language, the IANA ID (empty when it would repeat the city) and the offset. */
export type TimezoneChoice = { value: string; city: string; id: string; offset: string; search: string };

const offsetOf = (zone: string, now: Date) => new Intl.DateTimeFormat('en', { timeZone: zone, timeZoneName: 'shortOffset' })
  .formatToParts(now).find(part => part.type === 'timeZoneName')?.value || zone;

/** System first, then UTC, the city table, and every other zone the runtime knows, A–Z. */
export function timezoneChoices(current: string, lang: 'en' | 'zh', now = new Date(), system = resolveTimezone(SYSTEM_TIMEZONE)): TimezoneChoice[] {
  const available = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : Object.keys(CITIES);
  const rest = new Set([system, ...available]);
  if (current !== SYSTEM_TIMEZONE) { try { rest.add(resolveTimezone(current)); } catch { /* invalid: not listed */ } } // Keep accepted aliases from older settings.
  const order = ['UTC', ...FEATURED, ...[...rest].filter(z => z !== 'UTC' && !CITIES[z]).sort()];
  const row = (value: string, zone: string, city: string): TimezoneChoice => {
    const id = zone.replaceAll('_', ' ');
    const c = CITIES[zone];
    return { value, city, id: id === city ? '' : id, offset: offsetOf(zone, now),
      search: [city, zone, id, c?.en, c?.zh, ...(c?.also ?? [])].filter(Boolean).join('\n').toLocaleLowerCase() };
  };
  const seen = new Set<string>();
  // The system row shows no ID (design §15: “跟随系统 · 上海  GMT+8”); its zone is still searchable.
  const out = [{ ...row(SYSTEM_TIMEZONE, system, t('settings.timezoneSystem', { city: cityName(system, lang) }, lang)), id: '' }];
  for (const zone of order) {
    if (seen.has(zone)) continue;
    seen.add(zone);
    try { out.push(row(zone, zone, cityName(zone, lang))); } catch { /* the runtime can't format it */ }
  }
  return out;
}

/** Every word of the query appears in the row's city names (both languages), extra words or ID. */
export function matchesTimezone(choice: TimezoneChoice, query: string): boolean {
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return words.every(w => choice.search.includes(w));
}
