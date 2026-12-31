import { App, Modal, Platform, setIcon } from 'obsidian';
import type LoxoviPlugin from './main';
import { Key, getLang, t } from './i18n';
import {
  COUNT_TIMEOUT_MS, Listed, Preset, Range, buildQueue, compareRange, countFrom, dayKey, defaultPreset, etaSeconds, etaText,
  fromDayKey, monthLabel, months, presetFrom, rangeDate,
} from './range';

type Choice = Exclude<Preset, 'later'>;
const CHOICES: Choice[] = ['d7', 'd30', 'm3', 'all', 'from'];
type State = 'counting' | 'ready' | 'failed' | 'empty';

/**
 * Choose (after connecting) or change (later) the sync range — design §10 and §12.
 * One dialog; on phones a full-height sheet.
 */
export class RangeModal extends Modal {
  private state: State = 'counting';
  private list: Listed[] = [];
  private choice: Choice = 'd30';
  private fromDate?: number;
  private decided = false;
  private attempt = 0;
  private readonly now = Date.now();
  private readonly tz: string;

  constructor(app: App, private plugin: LoxoviPlugin, private mode: 'connect' | 'change', private closed: () => void = () => {}) {
    super(app);
    this.tz = plugin.timezone();
    const current = plugin.range;
    if (current && current.preset !== 'later') {
      this.choice = current.preset;
      if (current.preset === 'from' && current.from !== null) this.fromDate = current.from;
    }
  }

  onOpen(): void {
    this.modalEl.addClass('loxovi-range');
    if (Platform.isMobile) this.modalEl.addClass('loxovi-sheet', 'is-full');
    this.render();
    void this.count();
  }

  onClose(): void {
    this.contentEl.empty();
    this.attempt++;
    this.closed();
    // Closing after connecting is "Not now": the connection stays (§10).
    if (this.mode === 'connect' && !this.decided) void this.plugin.skipRange();
  }

  /** Close without deciding anything (plugin unloading). */
  dismiss(): void { this.decided = true; this.close(); }

  private async count(): Promise<void> {
    const attempt = ++this.attempt;
    this.state = 'counting'; this.render();
    try {
      const deadline = Date.now() + COUNT_TIMEOUT_MS;
      const list = await Promise.race([
        this.plugin.client().list(deadline, () => this.plugin.unloaded),
        new Promise<never>((_, reject) => window.setTimeout(() => reject(new Error('timeout')), COUNT_TIMEOUT_MS)),
      ]);
      if (attempt !== this.attempt) return;
      this.list = list;
      this.plugin.rememberList(list);
      const total = countFrom(list, null);
      if (!total && this.mode === 'connect') { this.state = 'empty'; this.render(); return; }
      if (this.mode === 'connect' && !this.prior()) this.choice = defaultPreset(total) as Choice;
      this.state = 'ready';
    } catch (error) {
      if (attempt !== this.attempt) return;
      console.error('loxovi: could not count recordings', error);
      this.state = 'failed';
    }
    this.render();
  }

  // ---- what each choice means ----
  /** The range chosen before (e.g. before disconnecting); "Not now" doesn't count. */
  private prior(): Range | undefined { const r = this.plugin.range; return r && r.preset !== 'later' ? r : undefined; }
  /** Range start of a choice; undefined for "From a date" before a date is picked. */
  private fromOf(choice: Choice): number | null | undefined {
    const current = this.plugin.range;
    if (this.mode === 'change' && current && choice === current.preset && choice !== 'from') return current.from;
    if (choice === 'from') return this.fromDate;
    return presetFrom(choice, this.now, this.tz);
  }
  private date(at: number): string { return rangeDate(at, this.now, this.tz, getLang()); }
  private eta(n: number): string { return etaText(etaSeconds(n, Platform.isMobile, this.plugin.speed.perItem()), getLang()); }

  // ---- rendering ----
  private render(): void {
    const root = this.contentEl;
    root.empty();
    if (Platform.isMobile && !this.modalEl.hasClass('is-full')) root.createDiv({ cls: 'loxovi-sheet-grabber' });
    if (this.state === 'empty') { this.renderEmpty(root); return; }
    const head = root.createDiv({ cls: 'loxovi-range-head' });
    if (this.mode === 'connect') {
      const ok = head.createDiv({ cls: 'loxovi-range-ok' });
      setIcon(ok.createSpan({ cls: 'loxovi-range-ok-icon' }), 'check');
      ok.createSpan({ text: t('syncRange.connected') });
      head.createEl('h2', { text: t('syncRange.title') });
      head.createEl('p', { cls: 'loxovi-range-sub', text: t('syncRange.body') });
    } else {
      head.createEl('h2', { text: t('syncRange.change.title') });
      head.createEl('p', { cls: 'loxovi-range-sub', text: this.nowText() });
    }
    const grid = root.createDiv({ cls: 'loxovi-range-grid' });
    this.renderOptions(grid.createDiv({ cls: 'loxovi-range-options', attr: { role: 'radiogroup' } }));
    this.renderMonths(grid.createDiv({ cls: 'loxovi-range-months' }));
    this.renderFooter(root.createDiv({ cls: 'loxovi-range-footer' }));
  }

  private nowText(): string {
    const range = this.plugin.range;
    const n = this.plugin.inVault(range?.from ?? null);
    if (!range || range.from === null) return t('syncRange.change.nowAll', { n });
    // Only the date: the range is a fixed start that doesn't roll (design L6).
    return t('syncRange.change.now', { date: this.date(range.from), n });
  }

  private renderEmpty(root: HTMLElement): void {
    root.addClass('is-empty');
    const ok = root.createDiv({ cls: 'loxovi-range-ok' });
    setIcon(ok.createSpan({ cls: 'loxovi-range-ok-icon' }), 'check');
    ok.createSpan({ text: t('syncRange.connected') });
    const body = root.createDiv({ cls: 'loxovi-range-empty' });
    setIcon(body.createDiv({ cls: 'loxovi-range-empty-icon' }), 'audio-lines');
    body.createDiv({ cls: 'loxovi-range-empty-title', text: t('syncRange.empty.title') });
    body.createDiv({ cls: 'loxovi-range-empty-body', text: t('syncRange.empty.body') });
    const footer = root.createDiv({ cls: 'loxovi-range-footer is-end' });
    footer.createDiv({ cls: 'loxovi-range-summary' });
    const done = footer.createDiv({ cls: 'loxovi-range-actions' }).createEl('button', { cls: 'mod-cta', text: t('syncRange.empty.done') });
    done.addEventListener('click', () => {
      this.decided = true; this.close();
      void this.plugin.startRange({ preset: 'all', from: null, chosenAt: Date.now() }, 0);
    });
  }

  private renderOptions(el: HTMLElement): void {
    const current = this.prior()?.preset;
    const suggested = this.mode === 'connect' && !this.prior() ? (this.state === 'ready' ? defaultPreset(countFrom(this.list, null)) : 'd30') : undefined;
    for (const choice of CHOICES) {
      const selected = this.choice === choice;
      const row = el.createDiv({ cls: `loxovi-range-option${selected ? ' is-selected' : ''}`, attr: { role: 'radio', 'aria-checked': String(selected), tabindex: '0' } });
      row.createSpan({ cls: 'loxovi-range-radio' });
      const main = row.createDiv({ cls: 'loxovi-range-option-main' });
      const label = main.createDiv({ cls: 'loxovi-range-option-label' });
      label.createSpan({ text: t(`syncRange.${choice}` as Key) });
      if (suggested === choice) label.createSpan({ cls: 'loxovi-range-badge', text: t('syncRange.suggested') });
      else if (current === choice) label.createSpan({ cls: 'loxovi-range-badge is-current', text: t('syncRange.current') });
      if (choice === 'from') this.datePicker(main);
      const count = row.createDiv({ cls: 'loxovi-range-count' });
      const from = this.fromOf(choice);
      if (this.state === 'counting') count.createSpan({ cls: 'loxovi-skeleton' });
      else if (this.state === 'failed') count.setText('—');
      else if (from !== undefined) count.setText(t('syncRange.count', { n: countFrom(this.list, from) }));
      const pick = () => { if (this.choice !== choice) { this.choice = choice; this.render(); } };
      row.addEventListener('click', evt => { if (!(evt.target as HTMLElement).closest('.loxovi-range-date')) pick(); });
      row.addEventListener('keydown', evt => { if (evt.key === 'Enter' || evt.key === ' ') { evt.preventDefault(); pick(); } });
    }
  }

  private datePicker(main: HTMLElement): void {
    const wrap = main.createDiv({ cls: 'loxovi-range-date' });
    const button = wrap.createEl('button', { cls: 'loxovi-range-date-button' });
    setIcon(button.createSpan({ cls: 'loxovi-range-date-icon' }), 'calendar');
    button.createSpan({ text: this.fromDate !== undefined ? dayKey(this.fromDate, this.tz) : t('syncRange.pickDate') });
    const input = wrap.createEl('input', { type: 'date', cls: 'loxovi-range-date-input', attr: { max: dayKey(this.now, this.tz), 'aria-label': t('syncRange.pickDate') } });
    if (this.fromDate !== undefined) input.value = dayKey(this.fromDate, this.tz);
    input.addEventListener('change', () => {
      const at = fromDayKey(input.value, this.tz);
      if (!Number.isFinite(at)) return;
      this.fromDate = at; this.choice = 'from'; this.render();
    });
    button.addEventListener('click', evt => {
      evt.preventDefault();
      try { (input as HTMLInputElement & { showPicker?: () => void }).showPicker?.(); } catch { input.focus(); }
    });
  }

  private renderMonths(el: HTMLElement): void {
    const head = el.createDiv({ cls: 'loxovi-range-months-head' });
    head.createSpan({ cls: 'loxovi-range-months-title', text: t('syncRange.byMonth') });
    const lang = getLang();
    if (this.state === 'counting') {
      head.createSpan({ cls: 'loxovi-range-months-total', text: t('syncRange.countingShort') });
      const rows = el.createDiv({ cls: 'loxovi-range-month-list' });
      for (let i = 0; i < 10; i++) {
        const row = rows.createDiv({ cls: 'loxovi-range-month is-skeleton' });
        row.createSpan({ cls: 'loxovi-skeleton' }); row.createSpan({ cls: 'loxovi-skeleton is-bar' }); row.createSpan({ cls: 'loxovi-skeleton is-short' });
      }
      return;
    }
    if (this.state === 'failed') {
      const box = el.createDiv({ cls: 'loxovi-range-failed' });
      const title = box.createDiv({ cls: 'loxovi-range-failed-title' });
      setIcon(title.createSpan({ cls: 'loxovi-range-failed-icon' }), 'alert-triangle');
      title.createSpan({ text: t('syncRange.countFailed.title') });
      box.createDiv({ cls: 'loxovi-range-failed-body', text: t('syncRange.countFailed.body') });
      box.createEl('button', { text: t('syncRange.countFailed.retry') }).addEventListener('click', () => void this.count());
      return;
    }
    const from = this.fromOf(this.choice);
    const list = months(this.list, from === undefined ? Infinity : from, this.tz);
    const oldest = list[list.length - 1];
    // Phones show the total only (the narrow sheet has no room for "since …").
    if (oldest) head.createSpan({ cls: 'loxovi-range-months-total', text: Platform.isMobile ? t('syncRange.totalShort', { n: countFrom(this.list, null) })
      : t('syncRange.total', { n: countFrom(this.list, null), month: monthLabel(oldest, true, lang) }) });
    const max = Math.max(1, ...list.map(m => m.count));
    const rows = el.createDiv({ cls: 'loxovi-range-month-list' });
    let year = -1;
    for (const m of list) {
      const first = m.year !== year; year = m.year;
      const row = rows.createDiv({ cls: `loxovi-range-month${m.synced ? ' is-in' : ''}${first ? ' is-year' : ''}`, attr: { role: 'button', tabindex: '0' } });
      row.createSpan({ cls: 'loxovi-range-month-label', text: monthLabel(m, first, lang) });
      const track = row.createSpan({ cls: 'loxovi-range-month-track' });
      const bar = track.createSpan({ cls: 'loxovi-range-month-bar' });
      bar.style.width = `${Math.max(m.count ? 4 : 0, Math.round(m.count / max * 100))}%`;
      bar.createSpan({ cls: 'loxovi-range-month-fill' }).style.width = `${m.count ? Math.round(m.synced / m.count * 100) : 0}%`;
      row.createSpan({ cls: 'loxovi-range-month-count', text: String(m.count) });
      const pick = () => { this.choice = 'from'; this.fromDate = m.start; this.render(); };
      row.addEventListener('click', pick);
      row.addEventListener('keydown', evt => { if (evt.key === 'Enter') pick(); });
    }
    el.createDiv({ cls: 'loxovi-range-months-hint', text: t('syncRange.monthHint') });
  }

  private renderFooter(el: HTMLElement): void {
    const text = el.createDiv({ cls: 'loxovi-range-summary' });
    const actions = el.createDiv({ cls: 'loxovi-range-actions' });
    const from = this.fromOf(this.choice);
    const picked = from !== undefined;
    const line = (main: string, bold?: string, small?: string) => {
      const top = text.createDiv({ cls: 'loxovi-range-summary-main' });
      if (bold !== undefined) {
        const [before, after] = main.split('\u0000');
        top.appendText(before); top.createEl('b', { text: bold }); top.appendText(after ?? '');
      } else top.setText(main);
      if (small) text.createDiv({ cls: 'loxovi-range-summary-small', text: small });
    };
    const withBold = (key: Key, vars: Record<string, string | number>, boldKey: string) => {
      const value = String(vars[boldKey]);
      // __n keeps the English singular/plural choice on the real count.
      return { main: t(key, { ...vars, [boldKey]: '\u0000', __n: vars[boldKey] }), bold: value };
    };

    if (this.mode === 'connect') {
      const phone = Platform.isMobile;
      if (this.state === 'counting') line(t('syncRange.counting'));
      else if (!picked) line(t('syncRange.pickDate'));
      else if (this.state === 'failed') line(from === null ? t('syncRange.summaryUnknownAll') : t('syncRange.summaryUnknown', { date: this.date(from) }), undefined, t('syncRange.countFailed.summary'));
      else {
        const n = countFrom(this.list, from);
        const downloads = buildQueue(this.list, from, this.plugin.have).length;
        const b = from === null ? withBold('syncRange.summaryAll', { n }, 'n') : withBold('syncRange.summary', { n, date: this.date(from) }, 'n');
        line(b.main, b.bold, t(phone ? 'syncRange.etaPhone' : 'syncRange.eta', { duration: this.eta(downloads) }));
      }
      const later = actions.createEl('button', { cls: 'loxovi-range-later', text: t('syncRange.notNow') });
      later.addEventListener('click', () => this.close());
      const start = actions.createEl('button', { cls: 'mod-cta', text: t('syncRange.start') });
      start.disabled = this.state === 'counting' || !picked;
      start.addEventListener('click', () => {
        if (!picked) return;
        this.decided = true; this.close();
        const count = this.state === 'ready' ? buildQueue(this.list, from, this.plugin.have).length : undefined;
        void this.plugin.startRange(this.rangeOf(from), count);
      });
      if (phone) actions.prepend(start);
      return;
    }

    // change
    const current = this.plugin.range?.from ?? null;
    const cancel = actions.createEl('button', { text: t('syncRange.change.cancel') });
    cancel.addEventListener('click', () => this.close());
    const go = actions.createEl('button', { cls: 'mod-cta' });
    const direction = picked ? compareRange(current, from) : 'same';
    if (this.state === 'counting') { line(t('syncRange.counting')); go.setText(t('syncRange.change.save')); go.disabled = true; return; }
    if (!picked || direction === 'same') {
      line(t('syncRange.change.same')); text.addClass('is-muted');
      go.setText(t('syncRange.change.save')); go.disabled = true; return;
    }
    if (direction === 'narrower') {
      line(t('syncRange.change.narrower', { date: this.date(from as number) }), undefined,
        t('syncRange.change.narrowerBody', { n: this.plugin.inVault(current, from) }));
      go.setText(t('syncRange.change.save'));
    } else {
      if (this.state === 'ready') {
        const n = buildQueue(this.list, from, this.plugin.have).length;
        const m = this.plugin.inVault(from);
        const b = withBold('syncRange.change.wider', { n }, 'n');
        line(b.main, b.bold, m > 0 ? t('syncRange.change.widerEta', { duration: this.eta(n), m })
          : t(Platform.isMobile ? 'syncRange.etaPhone' : 'syncRange.eta', { duration: this.eta(n) }));
      } else line(t('syncRange.change.widerUnknown', { date: from === null ? t('syncRange.all') : this.date(from) }), undefined, t('syncRange.countFailed.summary'));
      go.setText(t('syncRange.change.add'));
    }
    go.addEventListener('click', () => { this.close(); void this.plugin.changeRange(this.rangeOf(from)); });
  }

  private rangeOf(from: number | null | undefined): Range {
    return { preset: this.choice, from: from ?? null, chosenAt: Date.now() };
  }
}

/** "Stop here?" confirmation (§11). */
export class StopHereModal extends Modal {
  constructor(app: App, private n: number, private date: string, private confirm: () => void, private keep: () => void = () => {}) { super(app); }
  onOpen(): void {
    this.modalEl.addClass('loxovi-confirm');
    if (Platform.isMobile) this.modalEl.addClass('loxovi-sheet');
    const root = this.contentEl;
    root.createEl('h2', { text: t('confirm.stopHere.title') });
    root.createEl('p', { cls: 'loxovi-confirm-body', text: t('confirm.stopHere.body', { n: this.n, date: this.date }) });
    const actions = root.createDiv({ cls: 'loxovi-connect-footer is-end' }).createDiv({ cls: 'loxovi-connect-actions' });
    actions.createEl('button', { text: t('confirm.stopHere.keep') }).addEventListener('click', () => { this.close(); this.keep(); });
    const go = actions.createEl('button', { cls: 'mod-cta', text: t('confirm.stopHere.action') });
    go.addEventListener('click', () => { this.close(); this.confirm(); });
  }
  onClose(): void { this.contentEl.empty(); }
}
