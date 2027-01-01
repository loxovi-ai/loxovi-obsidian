import type { Lang } from './i18n';
import { APIError } from './sync';

/**
 * One emailed sign-in code as far as the dialog needs to know: where it went and
 * when another may be asked for. Never holds the code itself. Kept in memory on
 * the plugin, per address, so closing the dialog to read the email loses nothing. Same rules
 * as the loxovi app (SentCode.kt) and the server (docs/ACCOUNT_AUTH.md).
 */
export type SentCode = { email: string; sentAt: number; resendAt: number; /** Used up or refused: only a new code helps. */ dead?: boolean };

/** The server sends one sign-in code a minute to an address. */
export const RESEND_MS = 60_000;
/** A code is valid for 10 minutes. */
export const LIFETIME_MS = 600_000;

export const sentCode = (email: string, now: number): SentCode => ({ email, sentAt: now, resendAt: now + RESEND_MS });
/** Whole seconds until another code may be asked for; 0 when it may. */
export const resendSeconds = (sent: SentCode, now: number): number => Math.ceil(Math.max(0, sent.resendAt - now) / 1000);
export const usable = (sent: SentCode | undefined, now: number): sent is SentCode => !!sent && !sent.dead && now - sent.sentAt < LIFETIME_MS;
/** The server asked to wait before the next code. */
export const waiting = (sent: SentCode, seconds: number | undefined, now: number): SentCode => ({ ...sent, resendAt: now + (seconds ? seconds * 1000 : RESEND_MS) });

/** As the server compares addresses. */
export const cleanEmail = (value: string): string => value.trim().toLowerCase();
export const looksLikeEmail = (value: string): boolean => /^[^\s@]+@[^\s@]+$/.test(value);
/** Six digits; spaces and full-width digits from copying are fine. */
export const cleanCode = (value: string): string => value.normalize('NFKC').replace(/\s/g, '');
export const looksLikeCode = (value: string): boolean => /^\d{6}$/.test(value);
/** Language of the email. */
export const emailLocale = (lang: Lang): string => lang === 'zh' ? 'zh-Hans' : 'en';

/**
 * Whether signing in failed in a way that leaves the code useless. The server
 * uses it up before it looks at the account, so that includes the refusals
 * about the account. After a lost answer it may still work; if not, the server
 * says the code is wrong.
 */
export const codeIsDead = (error: unknown): boolean =>
  error instanceof APIError && ['code_expired', 'too_many_attempts', 'password_required', 'account_disabled', 'account_not_found'].includes(error.code);
