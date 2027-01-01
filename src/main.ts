import { App, MarkdownView, Notice, Platform, Plugin, TFile, TFolder, WorkspaceLeaf, getLanguage, setIcon } from 'obsidian';
import { Client } from './api';
import { Lang, UserError, getLang, setLang, t } from './i18n';
import { statusBarKey } from './status';
import { UiPreference, isLang, noteLang, uiLang } from './language';
import { APIError, Connection, NetworkError, Settings, SyncEngine, SyncState, apiOrigin, ended, errorText, fastForward, freshState, notePaths, safeFolder, writeRecording } from './sync';
import { Job, Speed, newJob, runJob, showsCard } from './history';
import { Listed, QueueItem, Range, buildQueue, fallbackRange, inRange } from './range';
import { RangeModal } from './range-modal';
import { Files, restamp } from './notes';
import { Entry, buildIndex, latestNoteLang, noteKind, stamps } from './library';
import { Platform as DevicePlatform, decideOnConnect, detectTakeover, deviceName, devicesIn, latestOtherWriter, newDeviceId } from './writer';
import { RECORDINGS_VIEW, RecordingsView } from './panel';
import { ConnectModal } from './connect';
import type { SentCode } from './email-code';
import { LoxoviSettings } from './settings';
import { Switcher } from './switch';
import { DEFAULT_ORIGIN, requestOrigin, savedOrigin } from './origin';
import { SYSTEM_TIMEZONE, resolveTimezone } from './timezone';

export type LocalConfig = {
  origin: string; folder: string; timezone: string;
  secretID: string; connection?: Connection; state: SyncState;
  /** Current signature; a new one is drawn each time this device becomes the writer. */
  device: string; myDevices: string[]; writer: boolean; writerSince: number;
  /** Other device IDs already in the vault when this device became the writer. */
  seen: string[];
  /**
   * Note language this device used up to 0.5 (set at its first sync). Since
   * 0.6 the vault's note language lives in data.json; this is only read when
   * data.json has none, so an upgrade keeps writing exactly what it wrote.
   */
  noteLang?: Lang;
  /** Settings → Language (this device only). Missing = "Auto". */
  uiLang?: UiPreference;
  invalid: boolean; panelShown: boolean;
  /** Connected as the writer; the sync range hasn't been chosen yet (no sync until it is). */
  askRange?: boolean;
  /** Downloading past recordings; its queue is stored under QUEUE. */
  job?: Job;
  /** The "Past recordings aren't synced" card was closed. */
  notStartedDismissed?: boolean;
  /** Processed recordings in the cloud before range start `from`, from the last list. */
  older?: { from: number | null; n: number };
};
/** Synced with the vault (data.json): the range and the note language belong to the vault, not to a device (R7). */
type VaultData = { range?: Range; noteLang?: Lang };
const QUEUE = 'loxovi-queue-v1';
/** A history job yields to the incremental sync at least this often. */
const SLICE_MS = 60_000;
const STORAGE = 'loxovi-v1';
const defaults = (): LocalConfig => ({ origin: DEFAULT_ORIGIN, folder: 'loxovi', timezone: SYSTEM_TIMEZONE, secretID: '',
  state: freshState(), device: '', myDevices: [], writer: false, writerSince: 0, seen: [], invalid: false, panelShown: false });

export type Phase = { kind: 'idle' } | { kind: 'syncing'; done: number; total?: number } | { kind: 'offline'; retryAt: number } | { kind: 'paused' };

function platform(): DevicePlatform {
  if (Platform.isIosApp) return Platform.isTablet ? 'ipad' : 'iphone';
  if (Platform.isAndroidApp) return 'android';
  if (Platform.isWin) return 'windows';
  if (Platform.isLinux) return 'linux';
  return 'mac';
}

class VaultFiles implements Files {
  /** `gone`: the plugin was unloaded. Nothing is written after that; a newer copy may be at work. */
  constructor(private app: App, private gone: () => boolean) {}
  private check(): void { if (this.gone()) throw new Error('unloaded'); }
  async read(path: string): Promise<string | null> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!file) return null;
    if (!(file instanceof TFile)) throw new UserError('error.folderInTheWay', { path }, `A folder occupies the note path: ${path}`);
    return this.app.vault.read(file);
  }
  async create(path: string, body: string): Promise<void> {
    const parts = path.split('/'); parts.pop(); let folder = '';
    for (const part of parts) {
      folder = folder ? `${folder}/${part}` : part;
      const found = this.app.vault.getAbstractFileByPath(folder);
      this.check();
      if (!found) await this.app.vault.createFolder(folder);
      else if (!(found instanceof TFolder)) throw new UserError('error.fileInTheWay', { folder }, `A file occupies the destination folder: ${folder}`);
    }
    this.check();
    await this.app.vault.create(path, body);
  }
  async replace(path: string, before: string, after: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) throw new UserError('error.noteMoved', {}, 'Note moved during sync. Retry to recover.');
    this.check();
    await this.app.vault.process(file, current => {
      this.check();
      if (current !== before) throw new UserError('error.noteChanged', {}, 'Note changed during sync. Retry will preserve your edit.');
      return after;
    });
  }
}

export default class LoxoviPlugin extends Plugin {
  config!: LocalConfig;
  phase: Phase = { kind: 'idle' };
  index = new Map<string, Entry>();
  pending: ReadonlySet<string> = new Set();
  switcher!: Switcher;
  private statusEl?: HTMLElement;
  private timer?: number;
  private engine?: SyncEngine;
  private task?: Promise<void>;
  private failures = 0;
  /**
   * Set first thing in onunload. Obsidian may start a new copy of the plugin
   * (update, off and on) while this one still waits for answers. From here on
   * this copy saves nothing, writes no note and shows no notice: save, saveVault,
   * setQueue, VaultFiles and toast check it. Ending its own unfinished sign-in in
   * the cloud is still allowed.
   */
  unloaded = false;
  private invalidNoticeShown = false;
  /** The "no longer valid" notice; it stays until the user reconnects or disconnects, wherever they do it. */
  private invalidNotice?: Notice;
  private indexTimer?: number;
  private listeners = new Set<() => void>();
  settingsTab?: LoxoviSettings;
  /** Sync range from data.json; undefined until chosen (or derived for a device taking over). */
  range?: Range;
  /** Note language from data.json; see noteLanguage(). */
  private vaultNoteLang?: Lang;
  private ribbonEl?: HTMLElement;
  /** Measured speed of history downloads in this session. */
  speed = new Speed();
  /** Creation times from the last recordings list, to skip out-of-range changes without downloading. */
  private known?: Map<string, number>;
  private jobStop = false;
  /** Set by stop(): the running sync ends after the current recording. */
  private cancelRun = false;
  private rerun = false;
  /** Set when the new address was saved by hand before 0.7.0: keep it and the folder named after it. */
  private folderOrigin?: string;

  async onload(): Promise<void> {
    const saved = this.app.loadLocalStorage(STORAGE) as Partial<LocalConfig> | null;
    if (saved?.origin === DEFAULT_ORIGIN) this.folderOrigin = DEFAULT_ORIGIN;
    this.config = { ...defaults(), ...saved };
    // In memory only: save() keeps the previous address on disk (see savedOrigin).
    this.config.origin = requestOrigin(this.config.origin);
    setLang(this.interfaceLang());
    await this.loadVault();
    if (this.unloaded) return;
    if (!this.config.device) { this.config.device = newDeviceId(platform()); this.config.myDevices = [this.config.device]; this.save(); }
    this.switcher = new Switcher(this);
    this.registerView(RECORDINGS_VIEW, leaf => new RecordingsView(leaf, this));
    this.ribbonEl = this.addRibbonIcon('audio-lines', t('command.openPanel'), () => void this.openPanel());
    this.ribbonEl.addClass('loxovi-brand-mark');
    if (!Platform.isMobile) {
      this.statusEl = this.addStatusBarItem();
      this.statusEl.addClass('loxovi-statusbar', 'mod-clickable');
      this.statusEl.addEventListener('click', () => void this.openPanel());
    }
    this.registerCommands();
    this.settingsTab = new LoxoviSettings(this.app, this);
    this.addSettingTab(this.settingsTab);
    this.switcher.register();

    const reindex = () => this.scheduleIndex();
    this.registerEvent(this.app.metadataCache.on('changed', reindex));
    this.registerEvent(this.app.metadataCache.on('resolved', reindex));
    this.registerEvent(this.app.vault.on('delete', reindex));
    this.registerEvent(this.app.vault.on('rename', reindex));
    this.registerInterval(window.setInterval(() => this.notify(), 30_000));

    this.app.workspace.onLayoutReady(() => {
      if (this.unloaded) return;
      this.rebuildIndex();
      if (!this.config.panelShown) { this.config.panelShown = true; this.save(); void this.openPanel(false); }
      // Upgrading from 0.4: the vault already synced everything; keep it that way (no dialog, no downloads).
      if (this.canWrite() && !this.range && !this.config.askRange && this.config.state.cursor !== '0') void this.saveRange(this.derivedRange());
      // Obsidian was closed while the range dialog was open: ask again.
      if (this.canWrite() && this.config.askRange) this.openRange('connect');
      void this.syncNow();
    });
    this.renderStatus();
  }

  /** Commands under their fixed IDs; called again after a language change (hotkeys are bound to the IDs). */
  private registerCommands(): void {
    const commands = [
      { id: 'toggle-summary-transcript', name: t('command.toggle'), icon: 'repeat', checkCallback: (checking: boolean) => this.switcher.command(checking) },
      { id: 'open-recordings', name: t('command.openPanel'), icon: 'audio-lines', callback: () => void this.openPanel() },
      { id: 'sync-now', name: t('command.syncNow'), checkCallback: (checking: boolean) => {
        if (!this.canWrite()) return false; if (!checking) void this.syncNow(true); return true;
      } },
      { id: 'connect', name: t('command.connect'), callback: () => this.openConnection() },
      { id: 'change-sync-range', name: t('command.changeRange'), icon: 'calendar', checkCallback: (checking: boolean) => {
        if (!this.canWrite() || this.config.askRange) return false; if (!checking) this.openRange('change'); return true;
      } },
    ];
    for (const command of commands) {
      try { this.removeCommand(command.id); } catch { /* not registered yet */ }
      this.addCommand(command);
    }
  }

  // ---- language (design obsidian-language §1–2) ----
  /** Obsidian's own language code; getLanguage() can't be affected by other plugins changing moment. */
  obsidianLanguage(): string { return getLanguage(); }
  /** The interface language for this device's setting. */
  interfaceLang(preference = this.config.uiLang): Lang { return uiLang(preference, () => this.obsidianLanguage()); }

  /** Settings → Language: save on this device and apply everywhere at once, no restart. */
  setInterfaceLanguage(preference: UiPreference): void {
    this.config = { ...this.config, uiLang: preference }; this.save();
    const lang = this.interfaceLang();
    if (lang === getLang()) { this.notify(); return; }
    setLang(lang);
    this.registerCommands();
    this.ribbonEl?.setAttribute('aria-label', t('command.openPanel'));
    this.switcher.relabel();
    for (const leaf of this.app.workspace.getLeavesOfType(RECORDINGS_VIEW)) if (leaf.view instanceof RecordingsView) leaf.view.relabel();
    this.notify();
  }

  /** The vault's note language (data.json → this device's 0.5 value → the latest note → the interface). */
  noteLanguage(): Lang {
    return noteLang(this.vaultNoteLang, this.config.noteLang, latestNoteLang(this.index), getLang()).lang;
  }

  /** Settings → Note language (writer only): new notes use it; existing notes stay until re-exported. */
  async setNoteLanguage(lang: Lang): Promise<void> {
    this.vaultNoteLang = lang;
    await this.saveVault({ noteLang: lang });
    this.notify();
  }

  private async loadVault(): Promise<void> {
    const data = (await this.loadData()) as VaultData | null;
    this.range = data?.range;
    this.vaultNoteLang = isLang(data?.noteLang) ? data.noteLang : undefined;
  }
  private async saveVault(patch: Partial<VaultData>): Promise<void> {
    if (this.unloaded) return;
    const data = ((await this.loadData()) as VaultData | null) ?? {};
    if (this.unloaded) return;
    await this.saveData({ ...data, ...patch });
  }
  /** data.json changed on another device (Obsidian Sync etc.). */
  async onExternalSettingsChange(): Promise<void> {
    await this.loadVault();
    if (this.listed) this.rememberList(this.listed);
    this.notify();
  }

  onunload(): void {
    this.unloaded = true; this.clearTimer(); this.listeners.clear(); this.hideInvalidNotice();
    this.rangeModal?.dismiss(); this.connectModal?.close();
    if (this.indexTimer !== undefined) window.clearTimeout(this.indexTimer);
    if (this.engine) this.engine.cancelled = true;
    // Not there yet when unloading during the first read of data.json in onload.
    (this.switcher as Switcher | undefined)?.unload();
  }

  // ---- shared state ----
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  notify(): void {
    if (this.unloaded) return;
    this.renderStatus();
    for (const listener of this.listeners) try { listener(); } catch (error) { console.error('loxovi: listener failed', error); }
    this.settingsTab?.refresh();
  }
  save(): void { if (!this.unloaded) this.app.saveLocalStorage(STORAGE, { ...this.config, origin: this.folderOrigin ?? savedOrigin(this.config.origin) }); }
  async saveRange(range: Range): Promise<void> {
    this.range = range;
    if (this.listed) this.rememberList(this.listed);
    await this.saveVault({ range });
    this.notify();
  }
  /** The vault's own range when data.json isn't available: from the earliest loxovi note (§6.8). */
  derivedRange(): Range {
    let earliest = Infinity;
    for (const e of this.index.values()) if (Number.isFinite(e.created)) earliest = Math.min(earliest, e.created);
    // askRange is set on every 0.5 connect; undefined means 0.4 made this connection.
    return fallbackRange(this.config.askRange === undefined, Number.isFinite(earliest) ? earliest : undefined, Date.now(), this.timezone());
  }
  timezone(): string { try { return resolveTimezone(this.config.timezone); } catch { return 'UTC'; } }
  /** Revision of the summary note already in the vault, if any. */
  readonly have = (id: string): number | undefined => this.index.get(id)?.summary?.revision;
  /** Recordings in the vault at or after `from`. */
  inVault(from: number | null, until: number | null = null): number {
    let n = 0;
    for (const e of this.index.values()) if (e.summary && inRange(e.created, from) && (until === null || e.created < until)) n++;
    return n;
  }
  private queue(): QueueItem[] { return (this.app.loadLocalStorage(QUEUE) as QueueItem[] | null) ?? []; }
  private setQueue(items: QueueItem[] | null): void { if (!this.unloaded) this.app.saveLocalStorage(QUEUE, items); }
  private setJob(job: Job | undefined): void { this.config = { ...this.config, job }; this.save(); if (!job) this.setQueue(null); }
  /** Remember the list: known creation times and how many recordings lie before the range. */
  private listed?: Listed[];
  rememberList(list: Listed[]): void {
    this.listed = list;
    this.known = new Map(list.map(r => [r.id, r.created]));
    const from = this.range?.from ?? null;
    // Before the range and not in the vault (narrowing keeps older notes; they aren't "not synced").
    const n = from === null ? 0 : list.filter(r => r.ready && r.created < from && this.have(r.id) === undefined).length;
    this.config = { ...this.config, older: { from, n } };
    this.save();
  }
  client(): Client { return new Client(this.config.origin, this.token()); }
  get connected(): boolean { return !!this.config.connection && !!this.token(); }
  canWrite(): boolean { return !this.unloaded && this.connected && this.config.writer && !this.config.invalid; }
  /** The progress card shows: first sync or adding older recordings, on the writer (§11). */
  historyCard(): boolean { return this.canWrite() && showsCard(this.config.job); }
  /** Display name of the device that writes the notes (never the random part). */
  writerName(): string | undefined { return deviceName(latestOtherWriter(stamps(this.index), this.config.myDevices)); }

  /** Become the writer: fresh signature, remember who else was writing. */
  private becomeWriter(now: number): Pick<LocalConfig, 'device' | 'myDevices' | 'writer' | 'writerSince' | 'seen'> {
    const device = newDeviceId(platform());
    const myDevices = [...this.config.myDevices.filter(d => d !== device), device].slice(-50);
    return { device, myDevices, writer: true, writerSince: now, seen: devicesIn(stamps(this.index), myDevices) };
  }
  private token(): string { return this.config.secretID ? this.app.secretStorage.getSecret(this.config.secretID) || '' : ''; }

  private scheduleIndex(): void {
    if (this.unloaded) return;
    if (this.indexTimer !== undefined) window.clearTimeout(this.indexTimer);
    this.indexTimer = window.setTimeout(() => { this.indexTimer = undefined; this.rebuildIndex(); }, 150);
  }
  rebuildIndex(): void {
    const notes = [];
    for (const file of this.app.vault.getMarkdownFiles()) {
      const cache = this.app.metadataCache.getFileCache(file);
      if (!noteKind(cache?.frontmatter)) continue;
      notes.push({ path: file.path, basename: file.basename, mtime: file.stat.mtime, frontmatter: cache?.frontmatter, headings: cache?.headings });
    }
    this.index = buildIndex(notes);
    this.notify();
  }

  private renderStatus(): void {
    if (!this.statusEl) return;
    const c = this.config;
    const key = statusBarKey({
      connected: this.connected,
      paused: !!c.invalid || (this.historyCard() && !!c.job?.paused),
      writer: c.writer, askRange: !!c.askRange, phase: this.phase.kind,
    });
    this.statusEl.empty();
    setIcon(this.statusEl.createSpan({ cls: 'loxovi-statusbar-icon' }), 'audio-lines');
    this.statusEl.createSpan({ text: `loxovi · ${t(key)}` });
  }

  // ---- UI entry points ----
  async openPanel(reveal = true): Promise<void> {
    if (this.unloaded) return;
    try {
      const workspace = this.app.workspace;
      let leaf = workspace.getLeavesOfType(RECORDINGS_VIEW)[0];
      if (!leaf) {
        leaf = workspace.getRightLeaf(false) ?? workspace.getLeaf('tab');
        await leaf.setViewState({ type: RECORDINGS_VIEW, active: reveal });
      }
      if (reveal) await workspace.revealLeaf(leaf);
    } catch (error) { console.error('loxovi: could not open the panel', error); }
  }
  /** Sign-in codes asked for, by address, the latest last (never the codes themselves); in memory only. */
  readonly sentCodes = new Map<string, SentCode>();
  /** At most one sign-in dialog; closed on unload, which cancels its sign-in. */
  private connectModal?: ConnectModal;
  openConnection(): void {
    if (this.unloaded || this.connectModal) return;
    const modal = this.connectModal = new ConnectModal(this.app, this, () => { if (this.connectModal === modal) this.connectModal = undefined; });
    modal.open();
  }
  /** Every notice from here goes through this; an unloaded plugin stays silent. */
  toast(content: string | DocumentFragment, duration: number): Notice | undefined { return this.unloaded ? undefined : new Notice(content, duration); }
  openSettings(): void {
    const setting = (this.app as unknown as { setting?: { open(): void; openTabById(id: string): void } }).setting;
    if (setting) { setting.open(); setting.openTabById(this.manifest.id); }
  }
  async openFile(path: string, how: 'same' | 'tab' | 'split' = 'same'): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) { this.rebuildIndex(); return; }
    const leaf: WorkspaceLeaf = how === 'tab' ? this.app.workspace.getLeaf('tab') : how === 'split' ? this.app.workspace.getLeaf('split', 'vertical') : this.app.workspace.getLeaf(false);
    await leaf.openFile(file, { active: true });
  }

  // ---- connection ----
  /** Validate a token, store it, decide whether this device writes, then sync. */
  async connect(token: string, origin: string, active: () => boolean = () => true): Promise<void> {
    origin = apiOrigin(origin);
    if (!/^cci_[a-f0-9]{64}$/.test(token)) throw new UserError('connect.error.tokenFormat');
    const connection = await new Client(origin, token).me();
    if (connection.mode !== 'both') throw new UserError('connect.error.mode');
    if (!active() || this.unloaded) throw new Error('cancelled');
    await this.stop();
    if (this.unloaded) throw new Error('cancelled');
    // Cancelled while the running sync was stopping: carry on with the connection we have.
    if (!active()) { void this.syncNow(); throw new Error('cancelled'); }
    const previous = this.connected ? new Client(this.config.origin, this.token()) : undefined;
    if (this.config.secretID) this.app.secretStorage.setSecret(this.config.secretID, '');
    if (previous) void ended(previous.revoke()).then(ok => { if (!ok) this.toast(t('notice.previousNotRevoked'), 15_000); });
    const secretID = `loxovi-${crypto.randomUUID()}`;
    this.app.secretStorage.setSecret(secretID, token);
    this.rebuildIndex();
    const now = Date.now();
    // Reconnecting after the connection became invalid: same account, same writer — continue where it stopped.
    const resume = this.config.invalid && this.config.writer && this.config.connection?.user_id === connection.user_id;
    if (resume) {
      this.config = { ...this.config, origin, secretID, connection, invalid: false };
    } else {
      const decision = decideOnConnect(stamps(this.index), this.config.myDevices, now);
      this.config = { ...this.config, origin, secretID, connection, state: freshState(), invalid: false, noteLang: undefined,
        job: undefined, askRange: decision.writer, notStartedDismissed: false, older: undefined,
        ...(decision.writer ? this.becomeWriter(now) : { writer: false }) };
      this.setQueue(null);
    }
    this.save(); this.failures = 0; this.hideInvalidNotice(); this.phase = { kind: 'idle' };
    this.notify();
    if (this.config.askRange) this.openRange('connect');
    void this.syncNow();
  }

  /**
   * This device is disconnected first, in one step; the cloud's answer, however
   * late, only decides whether a notice appears. It can't touch a connection
   * made in the meantime.
   */
  async disconnect(): Promise<void> {
    const secretID = this.config.secretID;
    if (!secretID) return;
    await this.stop();
    // Disconnected or replaced while the sync was stopping; whoever did that also revoked this connection.
    if (this.unloaded || this.config.secretID !== secretID) return;
    const token = this.token(), client = this.client();
    this.rangeModal?.dismiss();
    this.app.secretStorage.setSecret(secretID, '');
    this.config = { ...this.config, secretID: '', connection: undefined, state: freshState(), writer: false, invalid: false, job: undefined, askRange: false, older: undefined };
    this.setQueue(null); this.hideInvalidNotice();
    this.save(); this.phase = { kind: 'idle' }; this.notify();
    if (token && !await ended(client.revoke())) this.toast(t('notice.disconnectedNotRevoked'), 15_000);
  }

  private hideInvalidNotice(): void { this.invalidNotice?.hide(); this.invalidNotice = undefined; this.invalidNoticeShown = false; }

  /** A sign-in that didn't finish may have left a new connection in the cloud. Shown even when the dialog is closed. */
  signInUnconfirmed(): void { this.toast(t('notice.signInNotRevoked'), 15_000); }

  /** Manual take-over (settings toggle on) or hand-off (toggle off). */
  async setWriter(on: boolean): Promise<void> {
    await this.stop();
    if (!on) { this.config = { ...this.config, writer: false }; this.save(); this.phase = { kind: 'idle' }; this.notify(); return; }
    this.rebuildIndex();
    const now = Date.now();
    this.config = { ...this.config, ...this.becomeWriter(now) };
    // Taking over: keep the vault's range (§6.8); a device that never synced
    // fills in what the vault is missing instead of replaying the whole feed.
    if (!this.range) await this.saveRange(this.derivedRange());
    if (this.config.state.cursor === '0' && !this.config.job && !this.config.askRange) this.setJob(newJob('fill', this.range!.from));
    this.save();
    await this.claim();
    this.notify();
    void this.syncNow();
  }

  /**
   * Re-sign the newest note written by another device so that device notices
   * the hand-over before its next sync even when no new recording arrives.
   */
  private async claim(): Promise<void> {
    const other = stamps(this.index).filter(s => s.device && !this.config.myDevices.includes(s.device)).sort((a, b) => b.mtime - a.mtime)[0];
    if (!other) return;
    const entry = this.index.get(other.id);
    const ref = entry?.[other.kind as 'summary' | 'transcript'];
    const file = ref && this.app.vault.getAbstractFileByPath(ref.path);
    if (!(file instanceof TFile)) return;
    const lang = this.noteLanguage();
    const before = await this.app.vault.read(file);
    const after = await restamp(before, this.config.device, t('note.myNotes', {}, lang));
    if (!after || this.unloaded) return;
    await this.app.vault.process(file, current => current === before && !this.unloaded ? after : current);
  }

  async configure(changes: Partial<Pick<LocalConfig, 'folder' | 'timezone'>>): Promise<void> {
    if (changes.folder !== undefined) changes.folder = safeFolder(changes.folder);
    if (changes.timezone !== undefined) resolveTimezone(changes.timezone);
    this.config = { ...this.config, ...changes }; this.save(); this.notify();
  }

  async reexport(): Promise<void> {
    await this.stop();
    // Re-export only rewrites recordings in the sync range (§12), each once, in the vault's note language.
    this.setJob(newJob('reexport', this.range?.from ?? null));
    void this.syncNow(true);
  }

  /** Fetch one recording again and write whatever notes are missing. Returns the note paths. */
  async recreate(id: string): Promise<{ summary: string; transcript: string } | undefined> {
    if (!this.canWrite()) return;
    try {
      const secretID = this.config.secretID;
      const record = await this.client().content(id);
      if (this.unloaded || this.config.secretID !== secretID) return; // Disconnected or reconnected meanwhile.
      if (!record?.ready) { this.toast(t('notice.transcriptSyncing'), 4000); return; }
      const settings = await this.syncSettings();
      await writeRecording(new VaultFiles(this.app, () => this.unloaded), record, settings);
      this.rebuildIndex();
      return await notePaths(record, settings);
    } catch (error) { this.reportError(error, true); }
  }

  // ---- sync loop ----
  private clearTimer(): void { if (this.timer !== undefined) window.clearTimeout(this.timer); this.timer = undefined; }
  async stop(): Promise<void> {
    this.clearTimer(); this.cancelRun = true;
    if (this.engine) this.engine.cancelled = true;
    try { await this.task; } finally { this.engine = undefined; this.cancelRun = false; }
  }

  async syncNow(manual = false): Promise<void> {
    if (this.unloaded) return;
    if (this.task) { this.rerun = true; return; }
    this.clearTimer();
    if (!this.canWrite() || this.config.askRange) { this.notify(); return; }
    this.task = this.run(manual);
    try { await this.task; } finally {
      this.task = undefined; this.notify();
      if (this.rerun && !this.unloaded) { this.rerun = false; this.clearTimer(); this.timer = window.setTimeout(() => void this.syncNow(), 0); }
    }
  }

  private async syncSettings(): Promise<Settings> {
    // The writer fixes the vault's note language in data.json the first time it
    // writes (0.5 upgrade: this device's old value, so no note changes).
    const resolved = noteLang(this.vaultNoteLang, this.config.noteLang, latestNoteLang(this.index), getLang());
    if (resolved.source !== 'vault') { this.vaultNoteLang = resolved.lang; await this.saveVault({ noteLang: resolved.lang }); }
    return { folder: safeFolder(this.config.folder), timezone: resolveTimezone(this.config.timezone), origin: this.config.origin, folderOrigin: this.folderOrigin,
      userID: this.config.connection!.user_id, device: this.config.device, lang: resolved.lang };
  }

  private async run(manual: boolean): Promise<void> {
    let delay = 60_000; let retry = true;
    try {
      this.rebuildIndex();
      const other = detectTakeover(stamps(this.index), this.config.myDevices, this.config.seen, this.config.writerSince);
      if (other) {
        this.config = { ...this.config, writer: false }; this.save(); retry = false;
        this.toast(t('notice.takenOver', { device: deviceName(other) ?? t('device.other') }), 8000);
        return;
      }
      const client = this.client();
      const current = await client.me();
      if (this.unloaded) return;
      if (current.user_id !== this.config.connection?.user_id || current.id !== this.config.connection.id) throw new APIError(401); // Not the service's refusal: checked again later.
      if (!this.range) await this.saveRange(this.derivedRange());
      const range = this.range!;
      this.phase = { kind: 'syncing', done: 0 }; this.notify();
      const settings = await this.syncSettings();
      // First sync: jump to the end of the change feed (H0) before the list is
      // read; past recordings come from the list, newest first, once each.
      if (this.config.state.cursor === '0') {
        const stopping = () => this.cancelRun || this.unloaded;
        const head = await fastForward(client, '0', stopping);
        if (stopping()) { retry = false; return; }
        this.config = { ...this.config, state: { ...this.config.state, cursor: head } }; this.save();
      }
      this.engine = new SyncEngine(client, new VaultFiles(this.app, () => this.unloaded), settings, this.config.state, async state => {
        this.config = { ...this.config, state }; this.save();
      }, {
        progress: p => { if (!showsCard(this.config.job)) { this.phase = { kind: 'syncing', ...p }; this.notify(); } },
        pending: ids => { this.pending = new Set(ids); },
      }, { from: range.from, known: this.known });
      if (this.unloaded) return;
      const result = await this.engine.sync();
      if (this.engine.cancelled) { retry = false; return; }
      let more = result.more, conflicts = result.conflicts;
      const job = this.config.job;
      if (job && !job.paused && !more) {
        const outcome = await this.history(client, settings, job);
        if (outcome === 'cancelled') { retry = false; return; }
        more = outcome.more; conflicts += outcome.conflicts;
      }
      this.save();
      this.failures = 0; delay = more ? 500 : 60_000;
      this.phase = more ? this.phase : { kind: 'idle' };
      if (conflicts) this.toast(t('notice.conflict'), 6000);
    } catch (error) {
      if (this.unloaded) return;
      // Only the service's own refusal needs a new connection. Any other 401/403 goes to the
      // back-off below; each run starts with /me, so nothing is written until that passes.
      if (error instanceof APIError && error.rejected) {
        retry = false; this.config = { ...this.config, invalid: true }; this.save(); this.phase = { kind: 'paused' };
        if (!this.invalidNoticeShown) {
          this.invalidNoticeShown = true;
          this.invalidNotice = this.toast(createFragment(f => {
            f.appendText(t('notice.invalid') + ' ');
            const button = f.createEl('button', { text: t('notice.reconnect'), cls: 'loxovi-notice-button' });
            // A click on a notice closes it; this one stays until signing in worked.
            button.addEventListener('click', evt => { evt.stopPropagation(); this.openConnection(); });
          }), 0);
        }
        return;
      }
      this.failures++;
      delay = Math.min(300_000, 30_000 * 2 ** Math.min(this.failures - 1, 4));
      this.phase = { kind: 'offline', retryAt: Date.now() + delay };
      this.reportError(error, manual);
    } finally {
      if (!this.unloaded && retry && this.canWrite()) this.timer = window.setTimeout(() => void this.syncNow(), delay);
    }
  }

  /** One time slice of the history job (§11). Network errors propagate to the run's back-off. */
  private async history(client: Client, settings: Settings, job: Job): Promise<{ more: boolean; conflicts: number } | 'cancelled'> {
    const cancelled = () => this.unloaded || this.cancelRun;
    let queue = this.queue();
    if (!job.queued) {
      const list = await client.list(Infinity, () => this.unloaded);
      if (cancelled()) return 'cancelled';
      this.rememberList(list);
      queue = buildQueue(list, job.from, this.have, job.kind === 'reexport');
      this.setQueue(queue);
      job = { ...job, queued: true, next: 0, total: queue.length };
      this.setJob(job);
    }
    this.phase = { kind: 'syncing', done: job.next, total: job.total }; this.notify();
    const end = Date.now() + SLICE_MS;
    this.jobStop = false;
    const mine = () => this.config.job?.key === job.key;
    const result = await runJob(client, new VaultFiles(this.app, () => this.unloaded), settings, job, queue, {
      persist: next => { if (mine()) this.setJob({ ...next, paused: this.config.job!.paused }); },
      progress: next => {
        if (!showsCard(next)) this.phase = { kind: 'syncing', done: next.next, total: next.total };
        this.notify();
      },
      timed: ms => this.speed.add(ms),
      stop: () => cancelled() || this.jobStop || !mine() || !!this.config.job?.paused || Date.now() > end,
    });
    if (cancelled()) return 'cancelled';
    if (!result.finished || !mine()) return { more: !!this.config.job && !this.config.job.paused, conflicts: result.conflicts };
    const done = result.job;
    // Failures go to the normal retry of the incremental sync.
    if (done.failed.length) this.config = { ...this.config, state: { ...this.config.state, retry: [...new Set([...(this.config.state.retry ?? []), ...done.failed])] } };
    this.setJob(undefined);
    if (showsCard(done)) {
      if (done.failed.length) this.toast(t('notice.historyPartial', { n: done.written, m: done.failed.length }), 8000);
      else this.toast(t('notice.historyDone', { n: done.written }), 6000);
    }
    this.rebuildIndex();
    return { more: false, conflicts: result.conflicts };
  }

  // ---- sync range (§10–12) ----
  /** At most one range dialog; closed silently on unload so a stale one can't act. */
  rangeModal?: RangeModal;
  openRange(mode: 'connect' | 'change'): void {
    if (this.rangeModal) return;
    const modal = new RangeModal(this.app, this, mode, () => { if (this.rangeModal === modal) this.rangeModal = undefined; });
    this.rangeModal = modal;
    modal.open();
  }

  /** "Start syncing" after connecting. `count` is how many will be downloaded, when known. */
  async startRange(range: Range, count?: number): Promise<void> {
    await this.saveRange(range);
    this.config = { ...this.config, askRange: false };
    this.setJob(count === 0 ? undefined : newJob('first', range.from));
    void this.syncNow();
  }

  /** "Not now" or closing the dialog after connecting: nothing from before now; the card offers to choose later. */
  async skipRange(): Promise<void> {
    const now = Date.now();
    await this.saveRange({ preset: 'later', from: now, chosenAt: now });
    this.config = { ...this.config, askRange: false, notStartedDismissed: false };
    this.setJob(undefined);
    void this.syncNow();
  }

  /** Change the range later: widening downloads only what is missing; narrowing leaves notes alone (R3). */
  async changeRange(next: Range): Promise<void> {
    const previous = this.range;
    const prevFrom = previous?.from ?? null;
    await this.saveRange(next);
    const job = this.config.job;
    const wider = next.from === null ? prevFrom !== null : prevFrom !== null && next.from < prevFrom;
    if (wider) this.setJob(newJob('add', next.from, prevFrom));
    else if (job && (job.from === null || (next.from !== null && job.from < next.from))) this.setJob({ ...newJob(job.kind, next.from, job.previousFrom), paused: job.paused });
    this.config = { ...this.config, notStartedDismissed: true };
    this.save();
    void this.syncNow();
  }

  pauseHistory(): void {
    if (!this.config.job) return;
    this.jobStop = true;
    this.setJob({ ...this.config.job, paused: true });
    this.notify();
  }

  resumeHistory(): void {
    if (!this.config.job) return;
    this.jobStop = false;
    this.setJob({ ...this.config.job, paused: false });
    this.notify();
    void this.syncNow();
  }

  /** "Stop here": keep what is synced; the range starts at the oldest recording reached. */
  async stopHere(): Promise<void> {
    const job = this.config.job;
    if (!job) return;
    this.jobStop = true;
    const from = job.reached ?? (job.kind === 'add' ? job.previousFrom ?? null : this.range?.chosenAt ?? Date.now());
    this.setJob(undefined);
    await this.saveRange({ preset: 'from', from, chosenAt: Date.now() });
    this.notify();
  }

  /** Where "Stop here" would put the range start, for its confirmation. */
  stopHereDate(): number | null {
    const job = this.config.job;
    if (!job) return null;
    return job.reached ?? (job.kind === 'add' ? job.previousFrom ?? null : this.range?.chosenAt ?? Date.now());
  }

  private reportError(error: unknown, manual: boolean): void {
    if (this.unloaded) return;
    console.error('loxovi: sync failed', error);
    if (!manual) return;
    if (error instanceof NetworkError || (error instanceof APIError && (error.status >= 500 || [401, 403, 429].includes(error.status) && !error.rejected))) this.toast(t('notice.syncFailed'), 6000);
    else this.toast(t('notice.error', { message: errorText(error) }), 6000);
  }

  /** The markdown view showing `file`, if it is a loxovi note. */
  noteOf(file: TFile | null | undefined): { id: string; kind: 'summary' | 'transcript' } | null {
    if (!file) return null;
    return noteKind(this.app.metadataCache.getFileCache(file)?.frontmatter);
  }
  activeMarkdown(): MarkdownView | null { return this.app.workspace.getActiveViewOfType(MarkdownView); }
}
