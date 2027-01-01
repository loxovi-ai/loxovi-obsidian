import { App, Modal, Platform, setIcon } from 'obsidian';
import QRCode from 'qrcode';
import type LoxoviPlugin from './main';
import { request } from './api';
import { SentCode, cleanEmail, codeIsDead, resendSeconds, sentCode, usable, waiting } from './email-code';
import { APIError, NetworkError, apiOrigin } from './sync';
import { ConnectView, Requester, connectError, connectSwitch, connectWithEmail, connectWithToken, sendEmailCode } from './flow';
import { PairSnapshot, PairStart, PairingSession, pairingQR } from './pairing';
import { Key, UserError, getLang, t } from './i18n';
import { deviceName } from './writer';

type View = ConnectView;

/**
 * Connecting with a token (design §5, L5): hidden until the loxovi app can
 * create tokens. The token view, copy and checks stay; set to true to bring
 * them back. The footer links are chosen by `connectSwitch`.
 */
export const SHOW_TOKEN_LOGIN = false;

/**
 * One dialog, three contents (proposal §5). Desktop opens on the QR code;
 * phones open on email (the app has no loxovi:// return link; the QR code is one tap away) and the
 * dialog is shown as a bottom sheet.
 */
export class ConnectModal extends Modal {
  private view: View;
  private session?: PairingSession;
  /** The request of an email or token form in progress; dropped when its view goes away, which cancels it. */
  private attempt?: object;
  /** Counts down to the next code. */
  private ticker?: number;

  constructor(app: App, private plugin: LoxoviPlugin, private closed: () => void) {
    super(app);
    this.view = Platform.isMobile ? 'email' : 'qr';
  }

  onOpen(): void {
    this.modalEl.addClass('loxovi-connect');
    if (Platform.isMobile) this.modalEl.addClass('loxovi-sheet');
    this.show(this.view);
  }

  onClose(): void { this.stopSignIn(); this.contentEl.empty(); this.closed(); }

  private stopSignIn(): void { this.session?.stop(); this.session = undefined; this.attempt = undefined; window.clearInterval(this.ticker); }

  /** `sentTo`: show the code step for this address. */
  private show(view: View, sentTo?: string): void {
    this.stopSignIn();
    this.view = view;
    const root = this.contentEl;
    root.empty();
    if (Platform.isMobile) root.createDiv({ cls: 'loxovi-sheet-grabber' });
    root.createEl('h2', { cls: 'loxovi-connect-title', text: t('connect.title') });
    const privacy = root.createDiv({ cls: 'loxovi-privacy' });
    setIcon(privacy.createSpan({ cls: 'loxovi-privacy-icon' }), 'shield');
    privacy.createSpan({ text: t('connect.privacy') });
    if (view === 'qr') this.qr(root); else if (view === 'email') this.emailForm(root, sentTo); else this.tokenForm(root);
  }

  /** Bottom-left link to the next view (never a dead end), then the actions. */
  private footer(root: HTMLElement, view: View, actions: (el: HTMLElement) => void): void {
    const footer = root.createDiv({ cls: 'loxovi-connect-footer' });
    const next = connectSwitch(view, SHOW_TOKEN_LOGIN);
    const link = footer.createEl('a', { cls: 'loxovi-connect-switch', text: t(next.key), href: '#' });
    link.addEventListener('click', evt => { evt.preventDefault(); this.show(next.to); });
    actions(footer.createDiv({ cls: 'loxovi-connect-actions' }));
  }

  // ---- QR (desktop default; phones reach it from the email view) ----
  private qr(root: HTMLElement): void {
    const body = root.createDiv({ cls: 'loxovi-qr' });
    const box = body.createDiv({ cls: 'loxovi-qr-box' });
    const image = box.createEl('img', { cls: 'loxovi-qr-image', attr: { alt: t('connect.qrAlt') } });
    const overlay = box.createDiv({ cls: 'loxovi-qr-overlay is-hidden' });
    const side = body.createDiv({ cls: 'loxovi-qr-side' });
    side.createDiv({ cls: 'loxovi-qr-label', text: t('connect.code') });
    const code = side.createDiv({ cls: 'loxovi-qr-code', text: '······' });
    const steps = side.createEl('ol', { cls: 'loxovi-qr-steps' });
    steps.createEl('li', { text: t('connect.step1') });
    steps.createEl('li', { text: t('connect.step2') });
    const status = side.createDiv({ cls: 'loxovi-qr-status', attr: { role: 'status', 'aria-live': 'polite' } });
    const setStatus = (key: Key, spinning: boolean) => {
      status.empty();
      setIcon(status.createSpan({ cls: `loxovi-qr-status-icon${spinning ? ' is-spinning' : ''}` }), 'refresh-cw');
      status.createSpan({ text: t(key) });
    };
    const problem = (message: string, action: Key) => {
      image.addClass('is-dim'); overlay.empty(); overlay.removeClass('is-hidden'); status.empty();
      overlay.createDiv({ cls: 'loxovi-qr-overlay-text', text: message });
      const button = overlay.createEl('button', { text: t(action) });
      button.addEventListener('click', () => begin());
    };
    const origin = this.plugin.config.origin;
    const begin = () => {
      this.session?.stop();
      image.removeClass('is-dim'); overlay.addClass('is-hidden'); image.removeAttribute('src'); code.setText('······');
      setStatus('connect.waiting', true);
      const session = new PairingSession({
        start: () => request<PairStart>(origin, '/api/integrations/pair/start', '', 'POST', { mode: 'both', client: 'Obsidian' }),
        poll: secret => request<PairSnapshot>(origin, '/api/integrations/pair/poll', '', 'POST', { device_secret: secret }),
        cancel: secret => request<void>(origin, '/api/integrations/pair/cancel', '', 'POST', { device_secret: secret }),
      }, (snapshot, start) => {
        if (this.session !== session) return;
        if (start) void QRCode.toDataURL(pairingQR(origin, start.scan_code), { width: 300, margin: 1, errorCorrectionLevel: 'M', color: { dark: '#111111', light: '#ffffff' } })
          .then(src => { if (this.session === session) image.src = src; });
        code.setText(snapshot.display_code);
        if (snapshot.status === 'pending') setStatus('connect.waiting', true);
        else if (snapshot.status === 'scanned') setStatus('connect.scanned', true);
        else if (snapshot.status === 'approved') this.close();
        else if (snapshot.status === 'expired' || snapshot.status === 'cancelled') problem(t('connect.expired'), 'connect.refresh');
        else if (snapshot.status === 'denied') problem(t('connect.denied'), 'connect.retry');
      }, error => {
        if (this.session !== session) return;
        session.stop();
        problem(connectError(error, 'qr'), 'connect.retry');
      }, (token, active) => this.plugin.connect(token, origin, active), () => this.plugin.signInUnconfirmed());
      this.session = session;
      void session.start();
    };
    this.footer(root, 'qr', actions => {
      const cancel = actions.createEl('button', { text: t('connect.cancel') });
      cancel.addEventListener('click', () => this.close());
    });
    begin();
  }

  // ---- email (phone default): the address, then the code sent to it, like in the loxovi app ----
  private emailForm(root: HTMLElement, sentTo?: string): void {
    const sent = sentTo && this.plugin.sentCodes.get(sentTo);
    if (sent) { this.codeForm(root, sent); return; }
    const { form, field, fail } = this.formParts(root);
    const input = field('connect.email', 'email', 'name@example.com', 'email');
    input.value = [...this.plugin.sentCodes.keys()].at(-1) ?? '';
    form.createDiv({ cls: 'loxovi-hint', text: t('connect.emailHint') });
    this.submitRow(root, form, 'email', 'connect.sendCode', 'connect.sendingCode', active => this.sendCode(input.value, active), fail);
    window.setTimeout(() => input.focus(), 50);
  }

  private codeForm(root: HTMLElement, sent: SentCode): void {
    const { form, field, fail } = this.formParts(root);
    form.createDiv({ cls: 'loxovi-hint', text: t('connect.codeSentTo', { email: sent.email }) });
    const input = field('connect.emailCode', 'text', '123456', 'one-time-code');
    input.setAttribute('inputmode', 'numeric');
    const row = form.createDiv({ cls: 'loxovi-code-actions' });
    const resend = row.createEl('button', { text: t('connect.resend'), attr: { type: 'button' } });
    const change = row.createEl('button', { text: t('connect.changeEmail'), attr: { type: 'button' } });
    change.addEventListener('click', () => this.show('email'));
    const submit = this.submitRow(root, form, 'email', 'connect.action', 'connect.connecting', async active => {
      const current = this.plugin.sentCodes.get(sent.email) ?? sent;
      let used = false;
      try { await this.viaEmail(current.email, input.value, active, () => { used = true; this.spend(current); }); }
      catch (error) {
        input.value = '';
        if (codeIsDead(error)) this.spend(current);
        throw used && !(error instanceof UserError && error.key === 'connect.error.newAccount') ? new SpentCode(error) : error;
      }
    }, error => { fail(error); tick(); });
    const tick = () => {
      const now = this.plugin.sentCodes.get(sent.email) ?? sent, seconds = resendSeconds(now, Date.now());
      if (!this.attempt) { resend.disabled = seconds > 0; submit.disabled = !!now.dead; }
      resend.setText(seconds > 0 ? t('connect.resendIn', { s: seconds }) : t('connect.resend'));
    };
    resend.addEventListener('click', () => void this.act(resend, 'connect.resend', 'connect.sendingCode', active => this.sendCode(sent.email, active), error => { fail(error); tick(); }));
    this.ticker = window.setInterval(tick, 1000);
    tick();
    window.setTimeout(() => input.focus(), 50);
  }

  /** The code can't be used again; the wait before the next one stays. */
  private spend(sent: SentCode): void {
    const now = this.plugin.sentCodes.get(sent.email);
    if (now?.sentAt === sent.sentAt) this.remember({ ...now, dead: true });
  }
  private remember(sent: SentCode): void { this.plugin.sentCodes.delete(sent.email); this.plugin.sentCodes.set(sent.email, sent); }

  private async sendCode(value: string, active: () => boolean): Promise<void> {
    const email = cleanEmail(value), before = this.plugin.sentCodes.get(email);
    try {
      await sendEmailCode(this.requester(), email, getLang());
      this.remember(sentCode(email, Date.now()));
    } catch (error) {
      const now = Date.now();
      if (error instanceof NetworkError) {
        // The answer got lost; the email may be on its way. Remember it, so asking again leads on to the code.
        if (!usable(before, now)) this.remember({ email, sentAt: now, resendAt: now });
        throw error;
      }
      if (!(error instanceof APIError && error.code === 'rate_limited') || !before) throw error;
      this.remember(waiting(before, error.retryAfter, now));
      // A code went to this address moments ago: enter that one.
      if (!usable(before, now)) throw error;
    }
    if (active()) this.show('email', email);
  }

  private requester(): Requester {
    const origin = apiOrigin(this.plugin.config.origin);
    return (path, token, method, body) => request(origin, path, token, method, body);
  }

  private async viaEmail(email: string, code: string, active: () => boolean, codeUsed: () => void): Promise<void> {
    const origin = apiOrigin(this.plugin.config.origin);
    const device = deviceName(this.plugin.config.device);
    try {
      await connectWithEmail(this.requester(), email, code, device ? `Obsidian · ${device}` : 'Obsidian',
        token => this.plugin.connect(token, origin, active), { active, unconfirmed: () => this.plugin.signInUnconfirmed(), codeUsed });
    } catch (error) {
      // The form is gone, but an account was created: say so anyway.
      if (!active() && error instanceof UserError && error.key === 'connect.error.newAccount') this.plugin.toast(t('notice.error', { message: error.text() }), 15_000);
      throw error;
    }
    if (active()) this.close();
  }

  // ---- token ----
  private tokenForm(root: HTMLElement): void {
    const { form, field, fail } = this.formParts(root);
    const input = field('connect.token', 'password', 'cci_…', 'off');
    form.createDiv({ cls: 'loxovi-hint', text: t('connect.tokenHint') });
    this.submitRow(root, form, 'token', 'connect.action', 'connect.connecting', async active => {
      await connectWithToken(input.value, value => this.plugin.connect(value, this.plugin.config.origin, active));
      if (active()) this.close();
    }, error => fail(error, 'token'));
    window.setTimeout(() => input.focus(), 50);
  }

  // ---- shared by both forms ----
  private formParts(root: HTMLElement) {
    const form = root.createEl('form', { cls: 'loxovi-form' });
    let line: HTMLElement | undefined;
    const field = (label: Key, type: string, placeholder: string, autocomplete: string) => {
      const wrap = form.createDiv({ cls: 'loxovi-field' });
      const id = `loxovi-${label.replace(/\W/g, '-')}`;
      wrap.createEl('label', { text: t(label), attr: { for: id } });
      const input = wrap.createEl('input', { type, attr: { id, placeholder, autocomplete, autocapitalize: 'off', spellcheck: 'false' } });
      line = form.createDiv({ cls: 'loxovi-field-error is-hidden', attr: { role: 'alert' } });
      input.addEventListener('input', () => line?.addClass('is-hidden'));
      return input;
    };
    const fail = (error: unknown, view: View = 'email') => {
      line?.setText(error instanceof SpentCode ? t('connect.error.codeSpent', { message: connectError(error.reason, view) }) : connectError(error, view));
      line?.removeClass('is-hidden');
    };
    return { form, field, fail };
  }

  /** The main button (also Enter in the form), with the links and Cancel next to it. */
  private submitRow(root: HTMLElement, form: HTMLFormElement, view: View, label: Key, busy: Key, work: (active: () => boolean) => Promise<void>, failed: (error: unknown) => void): HTMLButtonElement {
    let submit!: HTMLButtonElement;
    const run = () => { if (!submit.disabled) void this.act(submit, label, busy, work, failed); };
    form.addEventListener('submit', evt => { evt.preventDefault(); run(); });
    this.footer(root, view, actions => {
      if (!Platform.isMobile) {
        const cancel = actions.createEl('button', { text: t('connect.cancel') });
        cancel.addEventListener('click', () => this.close());
      }
      submit = actions.createEl('button', { cls: 'mod-cta', text: t(label) });
      submit.addEventListener('click', run);
    });
    return submit;
  }

  /** One request at a time. Leaving the view (close, switch, another email) cancels it: `active` turns false and nothing is shown. */
  private async act(button: HTMLButtonElement, label: Key, busy: Key, work: (active: () => boolean) => Promise<void>, failed: (error: unknown) => void): Promise<void> {
    if (this.attempt) return;
    const attempt = this.attempt = {};
    const active = () => this.attempt === attempt;
    button.disabled = true; button.setText(t(busy));
    let error: unknown, ok = false;
    try { await work(active); ok = true; } catch (e) { error = e; }
    if (!active()) return; // Cancelled or done: this form is gone.
    this.attempt = undefined; button.disabled = false; button.setText(t(label));
    if (!ok) failed(error);
  }
}

/** Signing in got past the code, then failed: the code is used up. */
class SpentCode extends Error { constructor(public reason: unknown) { super('code used'); } }

/** Two-button confirmation (re-export, disconnect). */
export class ConfirmModal extends Modal {
  constructor(app: App, private title: Key, private body: Key, private action: Key, private danger: boolean, private confirm: () => void) { super(app); }
  onOpen(): void {
    this.modalEl.addClass('loxovi-confirm');
    if (Platform.isMobile) this.modalEl.addClass('loxovi-sheet');
    const root = this.contentEl;
    root.createEl('h2', { text: t(this.title) });
    root.createEl('p', { cls: 'loxovi-confirm-body', text: t(this.body) });
    const footer = root.createDiv({ cls: 'loxovi-connect-footer is-end' });
    const actions = footer.createDiv({ cls: 'loxovi-connect-actions' });
    actions.createEl('button', { text: t('confirm.cancel') }).addEventListener('click', () => this.close());
    const go = actions.createEl('button', { cls: this.danger ? 'mod-warning' : 'mod-cta', text: t(this.action) });
    go.addEventListener('click', () => { this.close(); this.confirm(); });
  }
  onClose(): void { this.contentEl.empty(); }
}
