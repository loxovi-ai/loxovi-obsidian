import { App, Modal, Platform, setIcon } from 'obsidian';
import QRCode from 'qrcode';
import type LoxoviPlugin from './main';
import { request } from './api';
import { apiOrigin } from './sync';
import { ConnectView, connectError, connectSwitch, connectWithEmail, connectWithToken } from './flow';
import { PairSnapshot, PairStart, PairingSession, pairingQR } from './pairing';
import { Key, t } from './i18n';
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
  /** The email or token sign-in in progress; dropped when its view goes away, which cancels it. */
  private attempt?: object;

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

  private stopSignIn(): void { this.session?.stop(); this.session = undefined; this.attempt = undefined; }

  private show(view: View): void {
    this.stopSignIn();
    this.view = view;
    const root = this.contentEl;
    root.empty();
    if (Platform.isMobile) root.createDiv({ cls: 'loxovi-sheet-grabber' });
    root.createEl('h2', { cls: 'loxovi-connect-title', text: t('connect.title') });
    const privacy = root.createDiv({ cls: 'loxovi-privacy' });
    setIcon(privacy.createSpan({ cls: 'loxovi-privacy-icon' }), 'shield');
    privacy.createSpan({ text: t('connect.privacy') });
    if (view === 'qr') this.qr(root); else this.form(root, view);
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

  // ---- email / token ----
  private form(root: HTMLElement, view: 'email' | 'token'): void {
    const form = root.createEl('form', { cls: 'loxovi-form' });
    const field = (label: Key, type: string, placeholder: string, autocomplete: string) => {
      const wrap = form.createDiv({ cls: 'loxovi-field' });
      const id = `loxovi-${label.replace(/\W/g, '-')}`;
      wrap.createEl('label', { text: t(label), attr: { for: id } });
      return wrap.createEl('input', { type, attr: { id, placeholder, autocomplete, autocapitalize: 'off', spellcheck: 'false' } });
    };
    let inputs: HTMLInputElement[];
    const error = () => form.querySelector<HTMLElement>('.loxovi-field-error') ?? form.createDiv({ cls: 'loxovi-field-error' });
    if (view === 'email') {
      inputs = [field('connect.email', 'email', 'name@example.com', 'username'), field('connect.password', 'password', '••••••••', 'current-password')];
      error().addClass('is-hidden');
      form.createDiv({ cls: 'loxovi-hint', text: t('connect.passwordOnce') });
    } else {
      inputs = [field('connect.token', 'password', 'cci_…', 'off')];
      error().addClass('is-hidden');
      form.createDiv({ cls: 'loxovi-hint', text: t('connect.tokenHint') });
    }
    let submit!: HTMLButtonElement;
    const run = async () => {
      if (this.attempt) return;
      const attempt = this.attempt = {};
      const active = () => this.attempt === attempt;
      const err = error();
      err.addClass('is-hidden');
      submit.disabled = true; submit.setText(t('connect.connecting'));
      try {
        if (view === 'email') await this.viaEmail(inputs[0].value.trim(), inputs[1].value, active);
        else await this.viaToken(inputs[0].value.trim(), active);
        if (active()) this.close();
      } catch (e) {
        if (!active()) return; // Cancelled: this form is gone.
        err.setText(connectError(e, view)); err.removeClass('is-hidden');
        if (view === 'email') inputs[1].value = '';
      } finally { if (active()) this.attempt = undefined; submit.disabled = false; submit.setText(t('connect.action')); }
    };
    form.addEventListener('submit', evt => { evt.preventDefault(); void run(); });
    this.footer(root, view, actions => {
      if (!Platform.isMobile) {
        const cancel = actions.createEl('button', { text: t('connect.cancel') });
        cancel.addEventListener('click', () => this.close());
      }
      submit = actions.createEl('button', { cls: 'mod-cta', text: t('connect.action') });
      submit.addEventListener('click', () => void run());
    });
    window.setTimeout(() => inputs[0].focus(), 50);
  }

  private async viaEmail(email: string, password: string, active: () => boolean): Promise<void> {
    const origin = apiOrigin(this.plugin.config.origin);
    const device = deviceName(this.plugin.config.device);
    await connectWithEmail((path, token, method, body) => request(origin, path, token, method, body), email, password,
      device ? `Obsidian · ${device}` : 'Obsidian', token => this.plugin.connect(token, origin, active), active, () => this.plugin.signInUnconfirmed());
  }

  private async viaToken(token: string, active: () => boolean): Promise<void> {
    await connectWithToken(token, value => this.plugin.connect(value, this.plugin.config.origin, active));
  }
}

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
