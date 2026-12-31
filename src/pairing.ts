import { UserError } from './i18n';
import { pairingOrigin } from './origin';
import { ended } from './sync';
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
// On the server, cancelling revokes only the connection this QR code created
// (also after it expired) and refuses a later approval. `unconfirmed` is called
// when the server didn't confirm that.
export class PairingSession {
  private current?: PairStart;
  private timer?: number;
  private stopped = false;
  private finished = false;
  constructor(private api: PairAPI,
    private changed: (snapshot: PairSnapshot, start?: PairStart) => void,
    private failed: (error: unknown) => void,
    private connected: (token: string, active: () => boolean) => Promise<void>,
    private unconfirmed: () => void = () => {}) {}

  async start(): Promise<void> {
    try {
      const start = await this.api.start();
      if (this.stopped) { await this.api.cancel(start.device_secret); return; } // The code was never shown, so nobody can approve it.
      this.current = start;
      if (!/^[a-f0-9]{64}$/.test(start.device_secret) || !Number.isFinite(Date.parse(start.expires_at))) throw new UserError('error.unreadable', {}, 'Invalid pairing response.');
      this.changed(start, start); this.schedule();
    } catch (error) { if (!this.stopped) this.failed(error); }
  }
  private schedule(): void {
    if (!this.stopped && !this.finished) this.timer = window.setTimeout(() => void this.poll(), Math.max(3, this.current?.interval || 3) * 1000);
  }
  async poll(): Promise<void> {
    const current = this.current;
    if (this.stopped || this.finished || !current) return;
    if (Date.now() >= Date.parse(current.expires_at)) {
      this.changed({ ...current, status: 'expired' }); this.finished = true; this.cancel(current); return;
    }
    try {
      const next = await this.api.poll(current.device_secret);
      if (this.stopped) return;
      if (next.status === 'approved') {
        if (!next.token || !/^cci_[a-f0-9]{64}$/.test(next.token)) throw new UserError('error.unreadable', {}, 'Invalid connection response.');
        await this.connected(next.token, () => !this.stopped);
        if (this.stopped) return;
        this.finished = true; this.changed(next); return;
      }
      this.changed(next);
      if (!['pending', 'scanned'].includes(next.status)) {
        this.finished = true;
        // It may have been approved just before it expired; the answer doesn't say.
        if (next.status === 'expired') this.cancel(current);
        return;
      }
    } catch (error) { if (!this.stopped) this.failed(error); }
    this.schedule();
  }
  private cancel(start: PairStart): void {
    void ended(this.api.cancel(start.device_secret)).then(ok => { if (!ok) this.unconfirmed(); });
  }
  stop(): void {
    this.stopped = true; window.clearTimeout(this.timer);
    if (this.current && !this.finished) this.cancel(this.current);
    this.current = undefined;
  }
}
