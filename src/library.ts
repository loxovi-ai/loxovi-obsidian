import type { Stamp } from './writer';
import { splitLineSentences } from './split';
import type { Lang } from './i18n';
import { langOfDuration } from './language';

// The panel works from the vault alone (metadata cache), so a device without a
// connection can still browse, search and switch notes synced from elsewhere.

export type NoteMeta = {
  path: string; basename: string; mtime: number;
  frontmatter?: Record<string, unknown>;
  headings?: { level: number; heading: string }[];
};
export type Kind = 'summary' | 'transcript';
/** `lang`: the note language the note was written in, when its properties tell. */
export type NoteRef = { path: string; mtime: number; device: string; revision: number; lang?: Lang };
export type Entry = {
  id: string; title: string; created: number; duration: number;
  summary?: NoteRef; transcript?: NoteRef;
  /** The summary note says the recording has a transcript. */
  hasTranscript: boolean;
};

const str = (v: unknown) => typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';

export function noteKind(fm: Record<string, unknown> | undefined): { id: string; kind: Kind } | null {
  if (!fm) return null;
  const id = str(fm.loxovi_id).trim();
  const kind = fm.loxovi_kind;
  if (!id || (kind !== 'summary' && kind !== 'transcript')) return null;
  return { id, kind };
}

/**
 * What the panel's "Transcript" button opens. It is a toggle: while that
 * recording's transcript is the open note the button reads "← Summary" and
 * takes the reader back to the summary (otherwise there is no way back from
 * the panel except clicking the already-highlighted row).
 */
export function rowButtonTarget(entryId: string, active: { id: string; kind: Kind } | null): Kind {
  return active?.id === entryId && active.kind === 'transcript' ? 'summary' : 'transcript';
}

/** Text, icon and accessible label of the row button for a given target (design: sync-range §5). */
export function rowButtonFace(target: Kind): { text: 'panel.row.transcript' | 'panel.row.summary'; label: 'panel.row.transcriptLabel' | 'panel.row.summaryLabel'; icon?: 'arrow-left' } {
  return target === 'summary'
    ? { text: 'panel.row.summary', label: 'panel.row.summaryLabel', icon: 'arrow-left' }
    : { text: 'panel.row.transcript', label: 'panel.row.transcriptLabel' };
}

const inConflicts = (path: string) => path.split('/').includes('_conflicts');

export function buildIndex(notes: NoteMeta[]): Map<string, Entry> {
  const index = new Map<string, Entry>();
  for (const note of notes) {
    if (inConflicts(note.path)) continue;
    const found = noteKind(note.frontmatter);
    if (!found) continue;
    const fm = note.frontmatter!;
    const ref: NoteRef = { path: note.path, mtime: note.mtime, device: str(fm.loxovi_device), revision: Number(fm.loxovi_revision) || 0, lang: langOfDuration(fm.duration) };
    let entry = index.get(found.id);
    if (!entry) {
      entry = { id: found.id, title: '', created: NaN, duration: 0, hasTranscript: false };
      index.set(found.id, entry);
    }
    const previous = entry[found.kind];
    // Duplicates (e.g. after re-exporting to a new folder): the newest wins.
    if (previous && previous.mtime >= ref.mtime) continue;
    entry[found.kind] = ref;
    const aliases = Array.isArray(fm.aliases) ? fm.aliases.map(str) : [str(fm.aliases)];
    const created = Date.parse(str(fm.loxovi_created)) || Date.parse(str(fm.date));
    const duration = Number(fm.loxovi_duration);
    if (found.kind === 'summary' || !entry.summary) {
      const h1 = note.headings?.find(h => h.level === 1)?.heading;
      entry.title = (found.kind === 'summary' ? aliases[0] : '') || entry.title || h1 || note.basename;
      if (Number.isFinite(created)) entry.created = created;
      if (Number.isFinite(duration)) entry.duration = duration;
    }
    if (found.kind === 'summary') entry.hasTranscript = typeof fm.transcript === 'string' && fm.transcript.length > 0;
  }
  for (const entry of index.values()) {
    if (!Number.isFinite(entry.created)) entry.created = (entry.summary ?? entry.transcript)!.mtime;
    if (entry.transcript) entry.hasTranscript = true;
    if (!entry.summary && entry.transcript) {
      // Transcript-only (summary deleted): strip the " · Transcript" alias suffix when we can.
      entry.title = entry.title.replace(/ · (原文|Transcript)$/, '');
    }
  }
  return index;
}

/** Note language of the most recently written loxovi note (design §2 error state). */
export function latestNoteLang(index: Map<string, Entry>): Lang | undefined {
  let best: NoteRef | undefined;
  for (const e of index.values()) for (const ref of [e.summary, e.transcript]) if (ref?.lang && (!best || ref.mtime > best.mtime)) best = ref;
  return best?.lang;
}

export function stamps(index: Map<string, Entry>): Stamp[] {
  const out: Stamp[] = [];
  for (const e of index.values()) for (const kind of ['summary', 'transcript'] as const) {
    const ref = e[kind];
    if (ref) out.push({ id: e.id, kind, device: ref.device, revision: ref.revision, mtime: ref.mtime });
  }
  return out;
}

/** Newest first, then by id for a stable order. */
export function sorted(entries: Iterable<Entry>): Entry[] {
  return [...entries].sort((a, b) => b.created - a.created || a.id.localeCompare(b.id));
}

// ---- Summary text: excerpt and search ----

/**
 * The summary body of a note: after the first H2 following the H1, up to the
 * action-items heading or the checksum marker. Our own headings are matched by
 * position, not language, so notes written in either language work.
 */
export function summaryBody(content: string): string {
  const end = content.search(/\n<!-- loxovi:sha256:/);
  const text = end >= 0 ? content.slice(0, end) : content;
  const lines = text.split('\n');
  let start = -1;
  let afterFrontmatter = 0;
  if (lines[0] === '---') { const close = lines.indexOf('---', 1); afterFrontmatter = close + 1; }
  for (let i = afterFrontmatter; i < lines.length; i++) if (/^## /.test(lines[i])) { start = i + 1; break; }
  if (start < 0 || /^## (待办|Action items)\s*$/.test(lines[start - 1])) return '';
  let stop = lines.length;
  for (let i = lines.length - 1; i >= start; i--) if (/^## (待办|Action items)\s*$/.test(lines[i])) { stop = i; break; }
  return lines.slice(start, stop).join('\n').trim();
}

/** Drop sections that are the server's "marked highlights" (their items start with ★). */
export function withoutHighlights(body: string): string {
  const sections: string[][] = [[]];
  for (const line of body.split('\n')) {
    if (/^#{1,6} /.test(line)) sections.push([line]); else sections[sections.length - 1].push(line);
  }
  return sections.filter(s => !s.some(l => /^\s*(?:[-*+]\s+)?(?:\*\*|__)?★/.test(l))).map(s => s.join('\n')).join('\n');
}

export function plain(markdown: string): string {
  return markdown
    .replace(/!?\[\[([^\]|]*)\|?([^\]]*)\]\]/g, (_, a: string, b: string) => b || a)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+(?:\[.\]\s+)?|\d+[.)]\s+)/gm, '')
    .replace(/(\*\*|__|==|~~|`)/g, '')
    .replace(/\\([\\`*_[\]|$^~=%#<>-])/g, '$1');
}

export function sentences(text: string): string[] {
  return text.split(/\n+/).flatMap(line => splitLineSentences(line)).map(s => s.trim()).filter(Boolean);
}

/** The first sentence of the summary, or the sentence containing the query. */
export function excerpt(content: string, query = ''): string {
  const text = (body: string) => sentences(plain(body.split('\n').filter(l => !/^#{1,6} /.test(l)).join('\n')));
  const full = summaryBody(content);
  const words = terms(query);
  if (words.length) {
    // A hit may be anywhere in the summary, including the marked highlights.
    const hit = text(full).map(s => s.replace(/^★\s*/, '')).find(s => words.some(w => s.toLocaleLowerCase().includes(w)));
    if (hit) return hit;
  }
  return text(withoutHighlights(full))[0] ?? '';
}

export const terms = (query: string): string[] => query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);

/** Title, aliases and summary body must contain every word. Transcripts are not searched. */
export function matches(entry: Entry, summaryText: string, query: string): boolean {
  const words = terms(query);
  if (!words.length) return true;
  const haystack = `${entry.title}\n${plain(summaryBody(summaryText))}`.toLocaleLowerCase();
  return words.every(w => haystack.includes(w));
}
