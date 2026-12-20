import { ItemView, Keymap, MarkdownView, Menu, Platform, TFile, WorkspaceLeaf, setIcon } from 'obsidian';
import type LoxoviPlugin from './main';
import { Key, getLang, t } from './i18n';
import { Entry, excerpt, matches, rowButtonFace, rowButtonTarget, sorted, terms } from './library';
import { Group, groupOf, panelTime, relativeTime, uiDuration, weekStart } from './format';
import { resolveTimezone } from './timezone';
import { etaSeconds, rangeDate } from './range';
import { StopHereModal } from './range-modal';

export const RECORDINGS_VIEW = 'loxovi-recordings';
const PAGE = 50;
type Dot = 'ok' | 'busy' | 'error' | 'warn' | undefined;

export class RecordingsView extends ItemView {
  private statusEl!: HTMLElement;
  private cardEl!: HTMLElement;
  private searchWrap!: HTMLElement;
  private search!: HTMLInputElement;
  private settingsButton!: HTMLElement;
  private clearButton!: HTMLElement;
  private listEl!: HTMLElement;
  private limit = PAGE;
  private texts = new Map<string, { mtime: number; text: string }>();
  private unsubscribe?: () => void;
  private searchTimer?: number;
  private tick?: number;
  private query = '';
  private lastSignature = '';
  private opened = false;

  constructor(leaf: WorkspaceLeaf, private plugin: LoxoviPlugin) { super(leaf); }
  getViewType(): string { return RECORDINGS_VIEW; }
  getDisplayText(): string { return 'loxovi'; }
  getIcon(): string { return 'audio-lines'; }

  async onOpen(): Promise<void> {
    this.opened = true;
    const root = this.contentEl;
    root.empty(); root.addClass('loxovi-panel');
    root.toggleClass('is-phone', Platform.isMobile);
    const header = root.createDiv({ cls: 'loxovi-panel-header' });
    const brand = header.createDiv({ cls: 'loxovi-brand' });
    setIcon(brand.createSpan({ cls: 'loxovi-brand-icon loxovi-brand-mark' }), 'audio-lines');
    brand.createSpan({ cls: 'loxovi-brand-name', text: 'loxovi' });
    const settings = this.settingsButton = header.createEl('button', { cls: 'clickable-icon loxovi-settings' });
    setIcon(settings, 'settings-2');
    settings.addEventListener('click', () => this.plugin.openSettings());
    this.statusEl = root.createDiv({ cls: 'loxovi-status', attr: { role: 'status', 'aria-live': 'polite' } });
    this.cardEl = root.createDiv({ cls: 'loxovi-card-slot' });
    this.searchWrap = root.createDiv({ cls: 'loxovi-search search-input-container' });
    this.search = this.searchWrap.createEl('input', { type: 'search', attr: { enterkeyhint: 'search', spellcheck: 'false' } });
    const clear = this.clearButton = this.searchWrap.createDiv({ cls: 'search-input-clear-button' });
    this.relabel();
    clear.addEventListener('click', () => { this.search.value = ''; this.onSearch(); });
    this.search.addEventListener('input', () => this.onSearch());
    this.listEl = root.createDiv({ cls: 'loxovi-list' });
    root.addEventListener('scroll', () => this.maybeMore());
    this.listEl.addEventListener('scroll', () => this.maybeMore());
    this.unsubscribe = this.plugin.subscribe(() => this.render());
    this.registerEvent(this.app.workspace.on('active-leaf-change', () => this.markActive(true)));
    this.registerEvent(this.app.workspace.on('file-open', () => this.markActive(true)));
    this.tick = window.setInterval(() => { if (this.plugin.phase.kind === 'offline') { this.renderStatus(); this.renderCard(); } }, 1000);
    this.render(true);
  }

  /** Header text drawn once on open; called again after a language change. */
  relabel(): void {
    if (!this.opened) return;
    this.settingsButton.setAttribute('aria-label', t('panel.settings'));
    this.search.setAttribute('placeholder', t('panel.search.placeholder'));
    this.search.setAttribute('aria-label', t('panel.search.placeholder'));
    this.clearButton.setAttribute('aria-label', t('panel.search.clear'));
  }

  async onClose(): Promise<void> {
    this.opened = false;
    this.unsubscribe?.();
    if (this.tick !== undefined) window.clearInterval(this.tick);
    if (this.searchTimer !== undefined) window.clearTimeout(this.searchTimer);
  }

  private onSearch(): void {
    this.searchWrap.toggleClass('has-query', !!this.search.value);
    if (this.searchTimer !== undefined) window.clearTimeout(this.searchTimer);
    this.searchTimer = window.setTimeout(() => {
      this.query = this.search.value; this.limit = PAGE;
      void this.loadTexts([...this.plugin.index.values()]).then(() => this.render(true));
    }, 200);
  }

  // ---- status line and card ----
  private status(): { text: string; dot: Dot; faint?: boolean } | null {
    const p = this.plugin, c = p.config;
    if (!p.connected) return p.index.size ? { text: t('panel.status.notConnectedHere'), dot: undefined, faint: true } : null;
    if (c.invalid || p.phase.kind === 'paused') return { text: t('panel.status.paused'), dot: 'error' };
    if (p.historyCard()) return null;
    // Waiting for the sync range: nothing is syncing yet.
    if (c.askRange) return { text: t('panel.status.connectedNotSyncing'), dot: undefined, faint: true };
    if (!c.writer) {
      const device = p.writerName();
      return { text: device ? t('panel.status.readOnly', { device }) : t('panel.status.readOnlyNoWriter'), dot: undefined, faint: true };
    }
    const phase = p.phase;
    if (phase.kind === 'syncing') return { text: phase.total !== undefined && phase.total > 1 ? t('panel.status.syncingCount', { done: phase.done, total: phase.total }) : t('panel.status.syncing'), dot: 'busy' };
    if (phase.kind === 'offline') return { text: t('panel.status.offline', { seconds: Math.max(1, Math.ceil((phase.retryAt - Date.now()) / 1000)) }), dot: 'warn' };
    const last = Date.parse(c.state.lastSuccess ?? '');
    if (!Number.isFinite(last)) return { text: t('panel.status.syncing'), dot: 'busy' };
    return { text: t('panel.status.synced', { relativeTime: relativeTime(last, Date.now(), getLang()) }), dot: 'ok' };
  }

  private renderStatus(): void {
    const s = this.status();
    this.statusEl.empty();
    this.statusEl.toggleClass('is-hidden', !s);
    if (!s) return;
    this.statusEl.toggleClass('is-faint', !!s.faint);
    if (s.dot) this.statusEl.createSpan({ cls: `loxovi-dot is-${s.dot}` });
    this.statusEl.createSpan({ text: s.text });
  }

  private renderCard(): void {
    const p = this.plugin;
    if (p.historyCard() && !(p.connected && p.config.invalid) && (p.connected || !p.index.size)) { this.progressCard(); return; }
    this.cardEl.empty();
    const card = (cls: string, title: Key, body: Key, action: Key, icon?: string) => {
      const el = this.cardEl.createDiv({ cls: `loxovi-card ${cls}` });
      const head = el.createDiv({ cls: 'loxovi-card-title' });
      if (icon) setIcon(head.createSpan({ cls: 'loxovi-card-icon' }), icon);
      head.createSpan({ text: t(title) });
      el.createDiv({ cls: 'loxovi-card-body', text: t(body) });
      const button = el.createEl('button', { cls: 'mod-cta', text: t(action) });
      button.addEventListener('click', () => p.openConnection());
    };
    if (!p.connected && !p.index.size) card('', 'panel.connect.title', 'panel.connect.body', 'panel.connect.action');
    else if (p.connected && p.config.invalid) card('is-error', 'panel.invalid.title', 'panel.invalid.body', 'panel.invalid.action', 'alert-triangle');
    else if (p.canWrite() && p.range?.preset === 'later' && !p.config.notStartedDismissed && !p.config.askRange) this.notStartedCard();
  }

  /** Past recordings: syncing / paused / offline (§11). Updated in place so buttons survive progress ticks. */
  private progressCard(): void {
    const p = this.plugin, job = p.config.job!;
    const offline = p.phase.kind === 'offline' && !job.paused;
    const shape = `${job.key}|${job.paused}|${offline}|${getLang()}`;
    let el = this.cardEl.querySelector<HTMLElement>('.loxovi-progress');
    if (!el || el.dataset.shape !== shape) {
      this.cardEl.empty();
      el = this.cardEl.createDiv({ cls: `loxovi-card loxovi-progress${offline ? ' is-warning' : ''}${job.paused ? ' is-paused' : ''}`, attr: { 'data-shape': shape } });
      const head = el.createDiv({ cls: 'loxovi-progress-head' });
      head.createSpan({ cls: 'loxovi-progress-title', text: t(job.paused ? 'history.paused' : offline ? 'history.offline' : 'history.syncing') });
      head.createSpan({ cls: 'loxovi-progress-count' });
      el.createDiv({ cls: 'loxovi-progress-bar' }).createDiv({ cls: 'loxovi-progress-fill' });
      const row = el.createDiv({ cls: 'loxovi-progress-row' });
      row.createSpan({ cls: 'loxovi-progress-info' });
      const actions = row.createDiv({ cls: 'loxovi-progress-actions' });
      if (job.paused) {
        actions.createEl('button', { cls: 'loxovi-plain', text: t('history.stopHere') }).addEventListener('click', () => {
          const current = p.config.job;
          if (!current) return;
          const from = p.stopHereDate();
          const date = from === null ? t('syncRange.all') : rangeDate(from, Date.now(), this.timezone(), getLang());
          new StopHereModal(this.app, p.inVault(from), date, () => void p.stopHere(), () => p.resumeHistory()).open();
        });
        actions.createEl('button', { cls: 'mod-cta', text: t('history.resume') }).addEventListener('click', () => p.resumeHistory());
      } else actions.createEl('button', { text: t('history.pause') }).addEventListener('click', () => p.pauseHistory());
    }
    const count = el.querySelector<HTMLElement>('.loxovi-progress-count')!;
    count.empty();
    if (job.queued) { count.createEl('b', { text: String(job.next) }); count.appendText(` / ${job.total}`); }
    el.querySelector<HTMLElement>('.loxovi-progress-fill')!.style.width = `${job.total ? Math.round(job.next / job.total * 100) : 0}%`;
    const lang = getLang();
    const info: string[] = [];
    if (offline && p.phase.kind === 'offline') info.push(t('history.resumesIn', { seconds: Math.max(1, Math.ceil((p.phase.retryAt - Date.now()) / 1000)) }));
    else {
      if (job.reached !== undefined) info.push(t('history.backTo', { date: rangeDate(job.reached, Date.now(), this.timezone(), lang) }));
      if (!job.paused && job.queued && job.total > job.next) {
        const seconds = etaSeconds(job.total - job.next, Platform.isMobile, p.speed.perItem());
        info.push(t('history.eta', { duration: uiDuration(seconds < 60 ? Math.max(10, Math.ceil(seconds / 10) * 10) : seconds, lang) }));
      }
    }
    el.querySelector<HTMLElement>('.loxovi-progress-info')!.setText(info.join(' · '));
  }

  /** After "Not now": offer to choose a range; can be closed (§10). */
  private notStartedCard(): void {
    const p = this.plugin;
    const el = this.cardEl.createDiv({ cls: 'loxovi-card' });
    const head = el.createDiv({ cls: 'loxovi-card-title' });
    head.createSpan({ text: t('history.notStarted.title') });
    const close = head.createEl('button', { cls: 'clickable-icon loxovi-card-close', attr: { 'aria-label': t('history.notStarted.dismiss') } });
    setIcon(close, 'x');
    close.addEventListener('click', () => { p.config.notStartedDismissed = true; p.save(); this.render(true); });
    el.createDiv({ cls: 'loxovi-card-body', text: t('history.notStarted.body') });
    el.createEl('button', { cls: 'mod-cta', text: t('history.notStarted.action') }).addEventListener('click', () => p.openRange('change'));
  }

  // ---- list ----
  private render(force = false): void {
    if (!this.opened) return;
    this.renderStatus();
    this.renderCard();
    const hideSearch = !this.plugin.connected && !this.plugin.index.size;
    this.searchWrap.toggleClass('is-hidden', hideSearch);
    const entries = this.visibleEntries();
    const signature = `${this.query}\n${this.limit}\n${getLang()}\n${this.footerSignature()}\n${entries.slice(0, this.limit).map(e => `${e.id}:${e.summary?.mtime}:${e.transcript?.path}:${e.title}`).join('|')}\n${Math.floor(Date.now() / 60_000)}`;
    if (!force && signature === this.lastSignature) { this.markActive(false); return; }
    this.lastSignature = signature;
    this.renderList(entries);
  }

  private footerSignature(): string {
    const p = this.plugin;
    return [p.canWrite(), p.range?.from, p.config.older?.from, p.config.older?.n, p.config.askRange].join(',');
  }

  private visibleEntries(): Entry[] {
    const all = sorted(this.plugin.index.values());
    if (!terms(this.query).length) return all;
    return all.filter(e => matches(e, this.texts.get(e.summary?.path ?? '')?.text ?? '', this.query));
  }

  private renderList(entries: Entry[]): void {
    const list = this.listEl;
    list.empty();
    if (!entries.length) {
      if (terms(this.query).length) this.empty('search', t('panel.noResults.title', { query: this.query.trim() }), t('panel.noResults.body'));
      else if (this.plugin.connected && !this.plugin.config.invalid) this.empty('audio-lines', t('panel.empty.title'), t('panel.empty.body'));
      return;
    }
    const lang = getLang();
    const timezone = this.timezone();
    const now = Date.now();
    const firstDay = weekStart(lang === 'zh' ? 'zh-CN' : navigator.language || 'en-US', lang);
    const shown = entries.slice(0, this.limit);
    let group: Group | undefined;
    for (const entry of shown) {
      const g = groupOf(entry.created, now, timezone, firstDay);
      if (g !== group) {
        group = g;
        list.createDiv({ cls: 'loxovi-group', text: t(`panel.group.${g}` as Key) });
      }
      this.row(entry, panelTime(entry.created, now, timezone, lang, firstDay), lang);
    }
    if (shown.length === entries.length && !terms(this.query).length) this.olderFooter();
    void this.loadTexts(shown).then(changed => { if (changed) this.fillExcerpts(); });
    this.fillExcerpts();
    this.markActive(false);
  }

  /** "Recordings before Nov 19 aren't synced. Add older…" at the end of the list (§1, writer only). */
  private olderFooter(): void {
    const p = this.plugin, range = p.range;
    if (!p.canWrite() || !range || range.from === null || p.config.askRange) return;
    const older = p.config.older;
    const n = older && older.from === range.from ? older.n : undefined;
    if (n === 0) return;
    const date = rangeDate(range.from, Date.now(), this.timezone(), getLang());
    const el = this.listEl.createDiv({ cls: 'loxovi-older' });
    el.appendText(n === undefined ? t('panel.olderNotSynced', { date }) : t('panel.olderNotSyncedCount', { date, n }));
    el.appendText(' ');
    const link = el.createEl('a', { text: t('panel.addOlder'), href: '#' });
    link.addEventListener('click', evt => { evt.preventDefault(); p.openRange('change'); });
  }

  private row(entry: Entry, time: string, lang: 'en' | 'zh'): void {
    const row = this.listEl.createDiv({ cls: 'loxovi-row', attr: { role: 'button', tabindex: '0', 'data-id': entry.id, 'aria-label': t('panel.row.open', { title: entry.title }) } });
    row.createDiv({ cls: 'loxovi-row-title', text: entry.title });
    const meta = row.createDiv({ cls: 'loxovi-row-meta' });
    meta.createSpan({ cls: 'loxovi-row-time', text: entry.duration ? `${time} · ${uiDuration(entry.duration, lang)}` : time });
    if (entry.transcript || entry.hasTranscript) {
      const button = meta.createEl('button', { cls: 'loxovi-row-transcript', attr: { 'data-target': '' } });
      setRowButton(button, 'transcript', entry.title);
      button.addEventListener('click', evt => {
        evt.stopPropagation();
        // A toggle: pressed while this transcript is open, and pressing it again goes back to the summary.
        const { note, view } = this.current();
        const target = rowButtonTarget(entry.id, note);
        const newTab = !!Keymap.isModEvent(evt);
        if (target === 'summary' && view?.file && !newTab) void this.plugin.switcher.toggle(view.file, view.leaf, false);
        else void this.openNote(entry, target, newTab ? 'tab' : 'same');
      });
    }
    row.createDiv({ cls: 'loxovi-row-excerpt' });
    const kind = entry.summary ? 'summary' : 'transcript';
    row.addEventListener('click', evt => void this.openNote(entry, kind, Keymap.isModEvent(evt) ? 'tab' : 'same'));
    row.addEventListener('keydown', evt => { if (evt.key === 'Enter' || evt.key === ' ') { evt.preventDefault(); void this.openNote(entry, kind, 'same'); } });
    row.addEventListener('contextmenu', evt => { evt.preventDefault(); this.menu(entry, evt); });
    if (Platform.isMobile) this.longPress(row, evt => this.menu(entry, evt));
  }

  private longPress(el: HTMLElement, fire: (evt: MouseEvent) => void): void {
    let timer: number | undefined;
    const cancel = () => { if (timer !== undefined) window.clearTimeout(timer); timer = undefined; };
    el.addEventListener('touchstart', evt => {
      const touch = evt.touches[0];
      cancel();
      timer = window.setTimeout(() => { timer = undefined; fire(new MouseEvent('contextmenu', { clientX: touch.clientX, clientY: touch.clientY })); }, 550);
    }, { passive: true });
    el.addEventListener('touchmove', cancel, { passive: true });
    el.addEventListener('touchend', cancel);
  }

  private menu(entry: Entry, evt: MouseEvent): void {
    const menu = new Menu();
    const main = entry.summary ?? entry.transcript;
    menu.addItem(i => i.setTitle(t('menu.openNewTab')).setIcon('lucide-file-plus').onClick(() => void this.openNote(entry, entry.summary ? 'summary' : 'transcript', 'tab')));
    if (entry.transcript) menu.addItem(i => i.setTitle(t('menu.openTranscriptRight')).setIcon('lucide-columns-2').onClick(() => void this.openNote(entry, 'transcript', 'split')));
    menu.addSeparator();
    menu.addItem(i => i.setTitle(t('menu.reveal')).setIcon('lucide-folder-open').onClick(() => {
      const file = main && this.app.vault.getAbstractFileByPath(main.path);
      const explorer = (this.app as unknown as { internalPlugins?: { getPluginById(id: string): { instance?: { revealInFolder?(f: TFile): void } } | null } }).internalPlugins?.getPluginById('file-explorer');
      if (file instanceof TFile) explorer?.instance?.revealInFolder?.(file);
    }));
    menu.addItem(i => i.setTitle(t('menu.copyLink')).setIcon('lucide-link').onClick(() => {
      const file = main && this.app.vault.getAbstractFileByPath(main.path);
      if (!(file instanceof TFile)) return;
      const link = this.app.metadataCache.fileToLinktext(file, '', true);
      void navigator.clipboard.writeText(`[[${link}|${entry.title.replace(/[[\]|#^]/g, ' ')}]]`);
    }));
    menu.showAtMouseEvent(evt);
  }

  private async openNote(entry: Entry, kind: 'summary' | 'transcript', how: 'same' | 'tab' | 'split'): Promise<void> {
    const where = how === 'same' ? this.app.workspace.getLeaf(false) : how;
    await this.plugin.switcher.open(entry.id, kind, where);
  }

  private empty(icon: string, title: string, body: string): void {
    const el = this.listEl.createDiv({ cls: 'loxovi-empty' });
    setIcon(el.createDiv({ cls: 'loxovi-empty-icon' }), icon);
    el.createDiv({ cls: 'loxovi-empty-title', text: title });
    el.createDiv({ cls: 'loxovi-empty-body', text: body });
  }

  private maybeMore(): void {
    const scroller = this.contentEl;
    if (scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 200) return;
    const total = this.visibleEntries().length;
    if (this.limit >= total) return;
    this.limit += PAGE;
    this.render(true);
  }

  private timezone(): string {
    try { return resolveTimezone(this.plugin.config.timezone); } catch { return 'UTC'; }
  }

  // ---- summaries: read lazily for excerpts and search ----
  private async loadTexts(entries: Entry[]): Promise<boolean> {
    let changed = false;
    for (const entry of entries) {
      const ref = entry.summary;
      if (!ref) continue;
      const cached = this.texts.get(ref.path);
      if (cached && cached.mtime === ref.mtime) continue;
      const file = this.app.vault.getAbstractFileByPath(ref.path);
      if (!(file instanceof TFile)) continue;
      try { this.texts.set(ref.path, { mtime: ref.mtime, text: await this.app.vault.cachedRead(file) }); changed = true; } catch { /* skip */ }
    }
    return changed;
  }

  private fillExcerpts(): void {
    const words = terms(this.query);
    for (const row of Array.from(this.listEl.querySelectorAll<HTMLElement>('.loxovi-row'))) {
      const entry = this.plugin.index.get(row.dataset.id ?? '');
      const target = row.querySelector<HTMLElement>('.loxovi-row-excerpt');
      if (!entry || !target) continue;
      const text = excerpt(this.texts.get(entry.summary?.path ?? '')?.text ?? '', this.query);
      highlight(target, text, words);
      highlight(row.querySelector<HTMLElement>('.loxovi-row-title')!, entry.title, words);
      target.toggleClass('is-hidden', !text);
    }
  }

  /** Highlight the row of the note in the active tab; its button reads "← Summary" while the transcript is open. */
  private markActive(scroll: boolean): void {
    const { note } = this.current();
    for (const row of Array.from(this.listEl.querySelectorAll<HTMLElement>('.loxovi-row'))) {
      const active = !!note && row.dataset.id === note.id;
      const onTranscript = active && note?.kind === 'transcript';
      row.toggleClass('is-active', active);
      row.toggleClass('is-transcript', onTranscript);
      const button = row.querySelector<HTMLElement>('.loxovi-row-transcript');
      if (button) setRowButton(button, onTranscript ? 'summary' : 'transcript', this.plugin.index.get(row.dataset.id ?? '')?.title ?? '');
      if (active && scroll) row.scrollIntoView({ block: 'nearest' });
    }
  }

  /** The loxovi note in the active (or, while the panel has focus, the most recent) tab. */
  private current(): { note: { id: string; kind: 'summary' | 'transcript' } | null; view: MarkdownView | null } {
    const leafView = this.app.workspace.getActiveViewOfType(MarkdownView) ?? this.app.workspace.getMostRecentLeaf()?.view;
    const view = leafView instanceof MarkdownView ? leafView : null;
    return { note: this.plugin.noteOf(view?.file), view };
  }
}

/** "原文" normally; "← 总结" while this recording's transcript is the open note. */
function setRowButton(button: HTMLElement, target: 'summary' | 'transcript', title: string): void {
  const face = rowButtonFace(target);
  const label = t(face.label, { title });
  if (button.dataset.target === target && button.getAttribute('aria-label') === label) return;
  button.dataset.target = target;
  button.empty();
  if (face.icon) setIcon(button.createSpan({ cls: 'loxovi-row-button-icon' }), face.icon);
  button.createSpan({ text: t(face.text) });
  button.setAttribute('aria-label', label);
}

function highlight(el: HTMLElement, text: string, words: string[]): void {
  el.empty();
  if (!words.length) { el.setText(text); return; }
  const lower = text.toLocaleLowerCase();
  let i = 0;
  while (i < text.length) {
    let best = -1, len = 0;
    for (const w of words) { const at = lower.indexOf(w, i); if (at >= 0 && (best < 0 || at < best)) { best = at; len = w.length; } }
    if (best < 0) { el.appendText(text.slice(i)); break; }
    if (best > i) el.appendText(text.slice(i, best));
    el.createSpan({ cls: 'loxovi-hit', text: text.slice(best, best + len) });
    i = best + len;
  }
}
