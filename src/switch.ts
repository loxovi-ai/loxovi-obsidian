import { Keymap, MarkdownView, Menu, Notice, TFile, WorkspaceLeaf } from 'obsidian';
import type LoxoviPlugin from './main';
import { t } from './i18n';
import type { Kind } from './library';

/** Section of the "⋯" / file menu item; see register(). */
export const MENU_SECTION = 'pane';

type Saved = { mode?: string; eState?: unknown };
type Action = { el: HTMLElement; kind: Kind };
type PrivateLeaf = WorkspaceLeaf & { tabHeaderInnerTitleEl?: HTMLElement };
type PrivateView = MarkdownView & { titleEl?: HTMLElement };

/**
 * Switching between a recording's summary and transcript (proposal §4):
 * header button, command, "⋯" menu, panel. Opens in the same tab (so Back
 * works), restores the other note's scroll position and mode from this
 * session, and explains with a notice when the paired note is missing.
 */
export class Switcher {
  private positions = new Map<string, Saved>();
  private actions = new WeakMap<MarkdownView, Action>();
  private views = new Set<MarkdownView>();

  constructor(private plugin: LoxoviPlugin) {}

  register(): void {
    const { workspace } = this.plugin.app;
    const refresh = () => this.refreshViews();
    this.plugin.registerEvent(workspace.on('file-open', refresh));
    this.plugin.registerEvent(workspace.on('active-leaf-change', refresh));
    this.plugin.registerEvent(workspace.on('layout-change', refresh));
    this.plugin.registerEvent(this.plugin.app.metadataCache.on('changed', refresh));
    this.plugin.registerEvent(workspace.on('file-menu', (menu: Menu, file) => {
      if (!(file instanceof TFile)) return;
      const note = this.plugin.noteOf(file);
      if (!note) return;
      // Not 'view.linked': since Obsidian 1.12 that section is folded into the
      // "Open linked view" submenu, which hid this item. 'pane' sits at the top
      // next to Reading view / Source mode.
      menu.addItem(item => item.setSection(MENU_SECTION)
        .setTitle(t(note.kind === 'summary' ? 'switch.toTranscript' : 'switch.toSummary'))
        .setIcon(note.kind === 'summary' ? 'text-quote' : 'notebook-text')
        .onClick(() => {
          const view = this.viewOf(file);
          void this.toggle(file, view?.leaf ?? this.plugin.app.workspace.getLeaf(false), false);
        }));
    }));
    workspace.onLayoutReady(refresh);
  }

  unload(): void {
    for (const view of this.views) { this.actions.get(view)?.el.remove(); this.actions.delete(view); }
    this.views.clear();
  }

  /** After a language change: rebuild the header buttons so their tooltips use the new language. */
  relabel(): void { this.unload(); this.refreshViews(); }

  command(checking: boolean): boolean {
    const view = this.plugin.activeMarkdown();
    const note = this.plugin.noteOf(view?.file);
    if (!view?.file || !note) return false;
    if (!checking) void this.toggle(view.file, view.leaf, false);
    return true;
  }

  private viewOf(file: TFile): MarkdownView | undefined {
    for (const leaf of this.plugin.app.workspace.getLeavesOfType('markdown')) {
      const view = leaf.view as MarkdownView;
      if (view.file === file) return view;
    }
    return undefined;
  }

  /** Keep a header button on every loxovi note and try to show the title in the tab. */
  refreshViews(): void {
    if (this.plugin.unloaded) return;
    for (const leaf of this.plugin.app.workspace.getLeavesOfType('markdown')) {
      const view = leaf.view as PrivateView;
      const note = this.plugin.noteOf(view.file);
      const current = this.actions.get(view);
      if (!note) {
        if (current) { current.el.remove(); this.actions.delete(view); this.views.delete(view); }
        continue;
      }
      if (!current || current.kind !== note.kind || !current.el.isConnected) {
        current?.el.remove();
        const label = t(note.kind === 'summary' ? 'switch.toTranscript' : 'switch.toSummary');
        const el = view.addAction(note.kind === 'summary' ? 'text-quote' : 'notebook-text', label,
          evt => { if (view.file) void this.toggle(view.file, view.leaf, Keymap.isModEvent(evt) !== false); });
        el.addClass('loxovi-switch-action');
        this.actions.set(view, { el, kind: note.kind });
        this.views.add(view);
      }
      this.retitle(leaf, view, note.id, note.kind);
    }
  }

  /**
   * Proposal Q2: tab and header titles come from the file name (rec_…). There
   * is no public API to change them; this writes the alias into the existing
   * elements and is re-applied on every workspace event. Obsidian may reset it
   * when it re-renders the header (e.g. after a rename) until the next event.
   */
  private retitle(leaf: PrivateLeaf, view: PrivateView, id: string, kind: Kind): void {
    const entry = this.plugin.index.get(id);
    if (!entry?.title) return;
    const text = kind === 'summary' ? entry.title : `${entry.title} · ${t('note.transcriptSuffix', {}, this.plugin.noteLanguage())}`;
    try {
      if (leaf.tabHeaderInnerTitleEl && leaf.tabHeaderInnerTitleEl.textContent !== text) leaf.tabHeaderInnerTitleEl.setText(text);
      if (view.titleEl && view.titleEl.textContent !== text) view.titleEl.setText(text);
    } catch { /* private elements changed: leave the file name */ }
  }

  /** Remember where the reader was in this note (scroll + reading/editing mode). */
  private remember(leaf: WorkspaceLeaf, file: TFile): Saved {
    const view = leaf.view instanceof MarkdownView ? leaf.view : undefined;
    const saved: Saved = { mode: view?.getMode(), eState: view?.getEphemeralState() };
    this.positions.set(file.path, saved);
    return saved;
  }

  async toggle(file: TFile, leaf: WorkspaceLeaf, newTab: boolean): Promise<void> {
    const note = this.plugin.noteOf(file);
    if (!note) return;
    await this.open(note.id, note.kind === 'summary' ? 'transcript' : 'summary', newTab ? 'tab' : leaf, file);
  }

  /** Open one side of a recording. `from` is the note being left, when switching. */
  async open(id: string, kind: Kind, where: WorkspaceLeaf | 'tab' | 'split', from?: TFile): Promise<void> {
    const { app } = this.plugin;
    let entry = this.plugin.index.get(id);
    if (!entry?.[kind]) { this.plugin.rebuildIndex(); entry = this.plugin.index.get(id); }
    const ref = entry?.[kind];
    const target = ref && app.vault.getAbstractFileByPath(ref.path);
    if (!(target instanceof TFile)) { this.missing(id, kind); return; }
    const leaf = where === 'tab' ? app.workspace.getLeaf('tab') : where === 'split' ? app.workspace.getLeaf('split', 'vertical') : where;
    const sourceMode = from && where !== 'tab' && where !== 'split' ? this.remember(where, from).mode : undefined;
    const saved = this.positions.get(target.path);
    const mode = saved?.mode ?? sourceMode;
    const eState = saved?.eState as Record<string, unknown> | undefined;
    await leaf.openFile(target, { active: true, state: mode ? { mode } : undefined, eState });
    // Reading view renders after openFile resolves and resets the scroll;
    // apply the saved position again once it has laid out.
    if (eState) for (const delay of [60, 250]) window.setTimeout(() => {
      if (leaf.view instanceof MarkdownView && leaf.view.file === target) leaf.view.setEphemeralState(eState);
    }, delay);
  }

  private missing(id: string, kind: Kind): void {
    const entry = this.plugin.index.get(id);
    if (kind === 'transcript') {
      if (entry && !entry.hasTranscript) { this.plugin.toast(t('notice.noTranscript'), 4000); return; }
      if (this.plugin.pending.has(id)) { this.plugin.toast(t('notice.transcriptSyncing'), 4000); return; }
    } else if (this.plugin.pending.has(id)) { this.plugin.toast(t('notice.transcriptSyncing'), 4000); return; }
    const message = t(kind === 'transcript' ? 'notice.noteMissing' : 'notice.summaryMissing');
    if (!this.plugin.canWrite()) { this.plugin.toast(message, 8000); return; }
    const notice = new Notice(createFragment(f => {
      f.appendText(message + ' ');
      const button = f.createEl('button', { text: t('notice.recreate'), cls: 'loxovi-notice-button' });
      button.addEventListener('click', () => {
        notice.hide();
        void this.plugin.recreate(id).then(paths => {
          // The metadata cache indexes the new file a moment later; open it by path.
          const path = paths?.[kind];
          if (path && this.plugin.app.vault.getAbstractFileByPath(path)) void this.plugin.openFile(path);
        });
      });
    }), 8000);
  }
}
