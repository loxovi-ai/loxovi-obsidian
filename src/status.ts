import type { Key } from './i18n';

export type StatusBarInput = {
  connected: boolean;
  /** Connection rejected (401/403), the sync loop paused, or the history job paused. */
  paused: boolean;
  writer: boolean;
  /** Connected on the writer, but the sync range hasn't been chosen yet. */
  askRange: boolean;
  phase: 'idle' | 'syncing' | 'offline' | 'paused';
};

/**
 * Text for the desktop status bar (`loxovi · …`). Follows the panel status
 * line: while the range dialog is still open nothing has synced, so it must
 * not say “Synced”.
 */
export function statusBarKey(s: StatusBarInput): Key {
  if (!s.connected) return 'status.bar.notConnected';
  if (s.paused || s.phase === 'paused') return 'status.bar.paused';
  if (s.askRange) return 'panel.status.connectedNotSyncing';
  if (!s.writer) return 'status.bar.readOnly';
  if (s.phase === 'syncing') return 'status.bar.syncing';
  if (s.phase === 'offline') return 'status.bar.offline';
  return 'status.bar.synced';
}
