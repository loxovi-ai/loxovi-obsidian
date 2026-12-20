import type { Lang } from './i18n';

// Interface language (per device) and note language (per vault), design
// obsidian-language §1–2. Pure functions so they can be tested without Obsidian.

/** Settings → Language. Stored in this device's local storage only. */
export type UiPreference = 'auto' | Lang;

/** Obsidian's language code → the plugin's: zh, zh-TW… → Chinese (Simplified); anything else → English. */
export function langFromObsidian(code: string | undefined | null): Lang {
  return typeof code === 'string' && code.trim().toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

/** The interface language for a preference. `obsidian` reads getLanguage(); a failure counts as English. */
export function uiLang(preference: UiPreference | undefined, obsidian: () => string): Lang {
  if (preference === 'zh' || preference === 'en') return preference;
  try { return langFromObsidian(obsidian()); } catch { return 'en'; }
}

/** Language of the interface when "Auto" (what the Auto description calls "now …"). */
export function autoLang(obsidian: () => string): Lang { return uiLang('auto', obsidian); }

export const isLang = (value: unknown): value is Lang => value === 'zh' || value === 'en';

/**
 * The vault's note language. In order:
 * 1. data.json (the vault setting, synced with the vault);
 * 2. this device's note language from 0.5 and earlier (kept so an upgrade
 *    writes exactly what it wrote before);
 * 3. the language of the most recent loxovi note in the vault (data.json not
 *    synced to this device);
 * 4. this device's interface language (a vault without loxovi notes).
 * `source` tells the caller whether data.json still has to be written.
 */
export function noteLang(vault: unknown, legacy: unknown, fromNotes: Lang | undefined, ui: Lang): { lang: Lang; source: 'vault' | 'legacy' | 'notes' | 'ui' } {
  if (isLang(vault)) return { lang: vault, source: 'vault' };
  if (isLang(legacy)) return { lang: legacy, source: 'legacy' };
  if (fromNotes) return { lang: fromNotes, source: 'notes' };
  return { lang: ui, source: 'ui' };
}

/** Language a loxovi note was written in, from its `duration` property ("45 分钟" / "45 min"). */
export function langOfDuration(duration: unknown): Lang | undefined {
  if (typeof duration !== 'string' || !duration.trim()) return undefined;
  if (/[秒分时]/.test(duration)) return 'zh';
  if (/\b(sec|min|hr)\b/.test(duration)) return 'en';
  return undefined;
}
