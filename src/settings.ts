import { AbstractInputSuggest, App, Platform, PluginSettingTab, Setting, SettingDefinitionItem, TFolder, requireApiVersion, setIcon } from 'obsidian';
import type LoxoviPlugin from './main';
import { Lang, getLang, t } from './i18n';
import type { UiPreference } from './language';
import { relativeTime } from './format';
import { errorText } from './sync';
import { rangeDate } from './range';
import { SYSTEM_TIMEZONE, cityName, resolveTimezone } from './timezone';
import { TimezonePicker } from './timezone-picker';
import { ConfirmModal } from './connect';

class FolderSuggest extends AbstractInputSuggest<TFolder> {
  constructor(app: App, private input: HTMLInputElement, private choose: (path: string) => void) { super(app, input); }
  protected getSuggestions(query: string): TFolder[] {
    const q = query.toLocaleLowerCase();
    return this.app.vault.getAllLoadedFiles()
      .filter((f): f is TFolder => f instanceof TFolder && !!f.path && f.path !== '/' && f.path.toLocaleLowerCase().includes(q))
      .sort((a, b) => a.path.localeCompare(b.path)).slice(0, 50);
  }
  renderSuggestion(folder: TFolder, el: HTMLElement): void { el.setText(folder.path); }
  selectSuggestion(folder: TFolder): void { this.input.value = folder.path; this.choose(folder.path); this.close(); }
}

/** One settings row: rendered by display() before Obsidian 1.13, by Obsidian from getSettingDefinitions() on 1.13+. */
type Row = { name: string; desc?: string; render?: (setting: Setting) => void | (() => void) };
type Section = { heading?: string; rows: Row[] };

/** Obsidian 1.13+ renders the tab from getSettingDefinitions() (and indexes it for settings search); older versions call display(). */
const DECLARATIVE = requireApiVersion('1.13.0');

/** Settings → Community plugins → loxovi (design §7, §13, §14): language on top, then Connection and Notes. */
export class LoxoviSettings extends PluginSettingTab {
  private shown = false;
  private lastSync?: Setting;
  private signature = '';
  /** Hints shown until the settings page closes (§13, §14). */
  private languageHint = false;
  private noteHint = false;

  constructor(app: App, private plugin: LoxoviPlugin) { super(app, plugin); }

  /** Cheap refresh from plugin events: only re-render when the structure changed. */
  refresh(): void {
    // On 1.13+ the definitions also feed settings search, so keep them current even while the tab is closed.
    if (!this.shown && !DECLARATIVE) return;
    if (this.structure() !== this.signature) { this.rerender(); return; }
    this.lastSync?.setDesc(this.lastSyncText());
  }

  private rerender(): void {
    if (this.plugin.unloaded) return;
    if (DECLARATIVE) this.update(); else this.display();
  }

  private structure(): string {
    const c = this.plugin.config;
    return [this.plugin.connected, c.writer, c.invalid, this.plugin.writerName(), c.folder, c.timezone, getLang(), c.uiLang, this.plugin.noteLanguage(), this.rangeText()].join('|');
  }

  private lastSyncText(): string {
    const last = Date.parse(this.plugin.config.state.lastSuccess ?? '');
    return Number.isFinite(last) ? t('settings.lastSync', { relativeTime: relativeTime(last, Date.now(), getLang()) }) : t('settings.neverSynced');
  }

  /** "Since Nov 19 (Last 30 days), 61 synced." on the writer; "Set by your Mac: since Nov 19." elsewhere (§7). */
  private rangeText(): string {
    const p = this.plugin, range = p.range;
    if (!range) return '';
    const lang = getLang();
    const date = range.from === null ? '' : rangeDate(range.from, Date.now(), p.timezone(), lang);
    if (!p.config.writer) {
      const device = p.writerName() ?? t('device.other');
      return range.from === null ? t('settings.rangeReadOnlyAll', { device }) : t('settings.rangeReadOnly', { device, date });
    }
    const n = p.inVault(range.from);
    if (range.from === null) return t('settings.rangeDescAll', { n });
    // Only the date: a preset becomes a fixed start that doesn't roll (design L6).
    return t('settings.rangeDesc', { date, n });
  }

  /** 1.13+: the same rows as display(), as definitions Obsidian renders and searches. */
  getSettingDefinitions(): SettingDefinitionItem[] {
    this.signature = this.structure();
    const head: SettingDefinitionItem = { type: 'group', cls: 'loxovi-settings-head-group', items: [{
      name: 'loxovi', desc: t('settings.version', { version: this.plugin.manifest.version }), searchable: false,
      render: setting => { setting.settingEl.addClass('loxovi-settings-head'); },
    }] };
    return [head, ...this.sections().map((section): SettingDefinitionItem => ({
      type: 'group', heading: section.heading,
      items: section.rows.map(row => ({ name: row.name, desc: row.desc, aliases: ['loxovi'], render: setting => row.render?.(setting) })),
    }))];
  }

  /** Before Obsidian 1.13 (minAppVersion is 1.11.4): render the same rows imperatively. */
  display(): void {
    this.shown = true;
    this.signature = this.structure();
    const el = this.containerEl;
    el.empty(); el.addClass('loxovi-settings');
    const head = el.createDiv({ cls: 'loxovi-settings-head' });
    head.createDiv({ cls: 'loxovi-settings-name', text: 'loxovi' });
    head.createDiv({ cls: 'loxovi-settings-version', text: t('settings.version', { version: this.plugin.manifest.version }) });
    for (const section of this.sections()) {
      if (section.heading) new Setting(el).setName(section.heading).setHeading();
      for (const row of section.rows) {
        const setting = new Setting(el).setName(row.name);
        if (row.desc) setting.setDesc(row.desc);
        row.render?.(setting);
      }
    }
  }

  private sections(): Section[] {
    this.containerEl.addClass('loxovi-settings');
    const p = this.plugin, c = p.config;
    const act = async (fn: () => Promise<void>) => {
      try { await fn(); } catch (error) { p.toast(t('notice.error', { message: error instanceof Error && error.message === 'folder' ? t('notice.folder') : errorText(error) }), 6000); }
      this.rerender();
    };
    const connection: Row[] = [];
    if (p.connected) {
      connection.push({ name: t('settings.connected'), desc: t('settings.connectedDesc'), render: s => { s
        .addButton(b => b.setButtonText(t('settings.disconnect')).setClass('mod-warning-text').onClick(() =>
          new ConfirmModal(this.app, 'confirm.disconnect.title', 'confirm.disconnect.body', 'confirm.disconnect.action', true, () => void act(() => p.disconnect())).open())); } });
      const device = p.writerName();
      connection.push({ name: t('settings.writer'),
        desc: c.writer ? t('settings.writerOn') : device ? t('settings.writerOff', { device }) : t('settings.writerOffNoWriter'),
        render: s => { s.addToggle(toggle => toggle.setValue(c.writer).onChange(on => void act(() => p.setWriter(on)))); } });
      const rangeText = this.rangeText();
      if (rangeText) connection.push({ name: t('settings.range'), desc: rangeText, render: s => {
        if (p.canWrite() && !c.askRange) s.addButton(b => b.setButtonText(t('settings.rangeChange')).onClick(() => p.openRange('change')));
      } });
      if (c.writer) connection.push({ name: t('settings.syncNow'), desc: this.lastSyncText(), render: s => {
        this.lastSync = s;
        s.addButton(b => b.setButtonText(t('settings.syncNow')).onClick(() => void p.syncNow(true)));
        return () => { if (this.lastSync === s) this.lastSync = undefined; };
      } });
      else this.lastSync = undefined;
    } else {
      this.lastSync = undefined;
      connection.push({ name: t('settings.notConnected'), render: s => { s
        .addButton(b => b.setButtonText(t('settings.connect')).setCta().onClick(() => p.openConnection())); } });
    }

    const notes: Row[] = [{ name: t('settings.folder'), desc: t('settings.folderDesc'), render: s => { s.addText(text => {
      text.setValue(c.folder).setPlaceholder('loxovi');
      text.inputEl.addClass('loxovi-folder-input');
      const apply = (value: string) => { if (value.trim() && value.trim() !== p.config.folder) void act(() => p.configure({ folder: value })); };
      new FolderSuggest(this.app, text.inputEl, apply);
      text.inputEl.addEventListener('blur', () => apply(text.inputEl.value));
      text.inputEl.addEventListener('keydown', evt => { if (evt.key === 'Enter') text.inputEl.blur(); });
      const icon = createSpan({ cls: 'loxovi-folder-icon' });
      setIcon(icon, 'folder');
      text.inputEl.parentElement?.prepend(icon);
    }); } }];
    const lang = getLang();
    let zoneLabel: string;
    try {
      const zone = resolveTimezone(c.timezone);
      zoneLabel = c.timezone === SYSTEM_TIMEZONE ? t('settings.timezoneSystem', { city: cityName(zone, lang) }) : cityName(zone, lang);
    } catch { zoneLabel = c.timezone; }
    notes.push({ name: t('settings.timezone'), render: s => { s.addButton(b => b.setButtonText(zoneLabel).onClick(() =>
      new TimezonePicker(this.app, c.timezone, value => { if (value !== p.config.timezone) void act(() => p.configure({ timezone: value })); }).open())); } });
    if (p.connected) notes.push(this.noteLanguageRow());
    if (p.canWrite()) notes.push({ name: t('settings.reexport'), desc: t('settings.reexportDesc'), render: s => { s
      .addButton(b => b.setButtonText(t('settings.reexportAction')).onClick(() =>
        new ConfirmModal(this.app, 'confirm.reexport.title', 'confirm.reexport.body', 'confirm.reexport.action', false, () => void act(() => p.reexport())).open())); } });

    return [
      { rows: [this.languageRow()] },
      { heading: t('settings.connection'), rows: connection },
      { heading: t('settings.notes'), rows: notes },
    ];
  }

  /** "中文" / "English" in their own script in menus; "Chinese" / "中文" inside a sentence (§13). */
  private static readonly OWN: Record<Lang, string> = { zh: '中文', en: 'English' };
  private languageName(lang: Lang): string { return t(lang === 'zh' ? 'language.zh' : 'language.en'); }

  /** Language (§13): Auto / 中文 / English, this device only, applied at once. */
  private languageRow(): Row {
    const p = this.plugin;
    const preference: UiPreference = p.config.uiLang ?? 'auto';
    const phone = Platform.isMobile;
    const desc = preference === 'auto'
      ? t(phone ? 'settings.languageDescAutoShort' : 'settings.languageDescAuto', { language: this.languageName(p.interfaceLang('auto')) })
      : t(phone ? 'settings.languageDescFixedShort' : 'settings.languageDescFixed', { language: this.languageName(preference) });
    return { name: t('settings.language'), desc, render: row => {
      row.addDropdown(d => d
        .addOption('auto', t('settings.language.auto'))
        .addOption('zh', LoxoviSettings.OWN.zh)
        .addOption('en', LoxoviSettings.OWN.en)
        .setValue(preference)
        .onChange(value => {
          const before = getLang();
          p.setInterfaceLanguage(value as UiPreference);
          if (getLang() !== before) this.languageHint = true;
          this.rerender();
        }));
      row.settingEl.addClass('loxovi-language-row');
      if (this.languageHint && p.connected && getLang() !== p.noteLanguage()) this.hint(row.descEl, t('settings.languageNoteHint'));
    } };
  }

  /** Note language (§14): the vault's, in data.json; the writer changes it, other devices only see it. */
  private noteLanguageRow(): Row {
    const p = this.plugin;
    const lang = p.noteLanguage();
    const name = t('settings.noteLanguage');
    if (!p.config.writer) return { name, desc: t('settings.noteLanguageReadOnly', { device: p.writerName() ?? t('device.other'), language: this.languageName(lang) }) };
    return { name, desc: t(Platform.isMobile ? 'settings.noteLanguageDescShort' : 'settings.noteLanguageDesc'), render: row => {
      row.addDropdown(d => d.addOption('zh', LoxoviSettings.OWN.zh).addOption('en', LoxoviSettings.OWN.en).setValue(lang)
        .onChange(value => { this.noteHint = true; void p.setNoteLanguage(value as Lang).then(() => this.rerender()); }));
      if (this.noteHint) this.hint(row.descEl, t('settings.noteLanguageHint', { language: this.languageName(lang) }));
    } };
  }

  private hint(descEl: HTMLElement, text: string): void {
    const hint = descEl.createDiv({ cls: 'loxovi-settings-hint' });
    setIcon(hint.createSpan({ cls: 'loxovi-settings-hint-icon' }), 'info');
    hint.createSpan({ text });
  }

  hide(): void { this.shown = false; this.lastSync = undefined; this.languageHint = false; this.noteHint = false; }
}
