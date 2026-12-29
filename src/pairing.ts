import { UserError } from './i18n';
import { pairingOrigin } from './origin';
export type PairState = 'pending' | 'scanned' | 'approved' | 'denied' | 'cancelled' | 'expired';
export type PairSnapshot = { status: PairState; client: string; mode: string; display_code: string; expires_at: string; token?: string };
export type PairStart = PairSnapshot & { device_secret: string; scan_code: string; interval: number };
export interface PairAPI {
  /** Always requests mode=both (the plugin has a single connection type). */
  start(): Promise<PairStart>;
  poll(secret: string): Promise<PairSnapshot>;
  cancel(secret: string): Promise<void>;
}
export function pairingQR(origin: string, code: string): string {
  if (!/^[a-f0-9]{64}$/.test(code)) throw new UserError('error.unreadable', {}, 'Invalid pairing code.');
  const url = new URL('loxovi://integration-pair');
  url.searchParams.set('v', '1'); url.searchParams.set('origin', pairingOrigin(origin)); url.searchParams.set('code', code);
  return url.toString();
}

// A session owns its timer and in-memory desktop secret. Cancellation also
// handles a late start response, so hidden dialogs cannot connect accounts.
export class PairingSession {
  private current?: PairStart;
  private timer?: number;
  private stopped = false;
  private finished = false;
  constructor(private api: PairAPI,
    private changed: (snapshot: PairSnapshot, start?: PairStart) => void,
    private failed: (error: unknown) => void,
    private connected: (token: string, active: () => boolean) => Promise<void>) {}

  async start(): Promise<void> {
    try {
      const start = await this.api.start();
      if (this.stopped) { await this.api.cancel(start.device_secret); return; }
      this.current = start;
      if (!/^[a-f0-9]{64}$/.test(start.device_secret) || !Number.isFinite(Date.parse(start.expires_at))) throw new UserError('error.unreadable', {}, 'Invalid pairing response.');
      this.changed(start, start); this.schedule();
    } catch (error) { if (!this.stopped) this.failed(error); }
  }
  private schedule(): void {
    if (!this.stopped && !this.finished) this.timer = window.setTimeout(() => void this.poll(), Math.max(3, this.current?.interval || 3) * 1000);
  }
  async poll(): Promise<void> {
    if (this.stopped || this.finished || !this.current) return;
    if (Date.now() >= Date.parse(this.current.expires_at)) {
      this.changed({ ...this.current, status: 'expired' }); this.finished = true; return;
    }
    try {
      const next = await this.api.poll(this.current.device_secret);
      if (this.stopped) return;
      if (next.status === 'approved') {
        if (!next.token || !/^cci_[a-f0-9]{64}$/.test(next.token)) throw new UserError('error.unreadable', {}, 'Invalid connection response.');
        await this.connected(next.token, () => !this.stopped);
        if (this.stopped) return;
        this.finished = true; this.changed(next); return;
      }
      this.changed(next);
      if (!['pending', 'scanned'].includes(next.status)) { this.finished = true; return; }
    } catch (error) { if (!this.stopped) this.failed(error); }
    this.schedule();
  }
  stop(): void {
    this.stopped = true; window.clearTimeout(this.timer);
    if (this.current && !this.finished) void this.api.cancel(this.current.device_secret).catch(() => {});
    this.current = undefined;
  }
}
