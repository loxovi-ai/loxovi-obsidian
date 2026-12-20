import { Lang, UserError, t } from './i18n';
import { dueDate, formatDuration, localDateTime, offsetClock, speakerLabel, summaryDate, transcriptDate } from './format';
import { splitParagraphSentences } from './split';
import { escapeInline, escapeParagraph, linkAlias, neutralizeMarkers, yamlList, yamlString } from './markdown';

export type Segment = { speaker?: string; speaker_index: number; speaker_name: string; start_ms: number; end_ms: number; text: string };
export type ActionItem = { text: string; owner?: string; due?: string };
export type Recording = {
  id: string; title: string; created_at: string; revision: string; ready: boolean; mode: string;
  status: string; summary_state: string; duration_seconds: number;
  summary?: string; summary_meta?: { action_items?: ActionItem[] };
  transcript?: string; transcript_segments?: Segment[];
};

/** Everything a note depends on besides the recording. Same context + recording = same bytes. */
export type NoteContext = {
  lang: Lang; timezone: string; origin: string; account: string; device: string;
  /** File basenames (without .md) used for the two-way links. */
  summaryBase: string; transcriptBase: string;
};

const TEN_MINUTES = 600_000;
const SPEAKER_RUN = 120_000;
const TIME_ONLY_RUN = 60_000;

export const hasTranscript = (r: Recording): boolean => !!(r.transcript && r.transcript.trim()) || !!r.transcript_segments?.some(s => s.text.trim());
const title = (r: Recording, lang: Lang) => r.title.replace(/\s+/g, ' ').trim() || t('note.untitled', {}, lang);

/** Speakers in order of first appearance (speaker_index is 1-based by first appearance). */
export function speakers(segments: Segment[] | undefined, lang: Lang): string[] {
  const seen = new Map<number, string>();
  for (const s of segments ?? []) if (s.speaker_index > 0 && !seen.has(s.speaker_index)) seen.set(s.speaker_index, speakerLabel(s.speaker_index, s.speaker_name, lang));
  return [...seen.entries()].sort((a, b) => a[0] - b[0]).map(([, name]) => name);
}

function frontmatter(lines: [string, string | undefined][]): string {
  return `---\n${lines.filter(([, v]) => v !== undefined).map(([k, v]) => `${k}: ${v}`).join('\n')}\n---\n`;
}

function technical(r: Recording, ctx: NoteContext, kind: 'summary' | 'transcript'): [string, string][] {
  return [
    ['loxovi_id', yamlString(r.id)],
    ['loxovi_kind', kind],
    ['loxovi_account', yamlString(ctx.account)],
    ['loxovi_origin', yamlString(ctx.origin)],
    ['loxovi_created', yamlString(new Date(r.created_at).toISOString())],
    ['loxovi_revision', /^\d+$/.test(r.revision) ? r.revision : yamlString(r.revision)],
    ['loxovi_duration', String(Math.max(0, Math.round(r.duration_seconds || 0)))],
    ['loxovi_device', yamlString(ctx.device)],
  ];
}

function created(r: Recording): Date {
  const date = new Date(r.created_at);
  if (!Number.isFinite(date.getTime())) throw new UserError('error.badDate', {}, 'Recording has an invalid creation date.');
  return date;
}

function actionItem(item: ActionItem, lang: Lang): string {
  const clean = (s: string) => neutralizeMarkers(s).replace(/[\r\n]+/g, ' ').trim();
  let line = `- [ ] ${clean(item.text)}`;
  const owner = typeof item.owner === 'string' ? clean(item.owner) : '';
  const due = typeof item.due === 'string' && item.due.trim() ? dueDate(clean(item.due), lang) : '';
  if (owner) line += ` — ${owner}`;
  if (due) line += lang === 'zh' ? `（${due}）` : ` (${due})`;
  return line;
}

export function renderSummary(r: Recording, ctx: NoteContext): string {
  const { lang } = ctx;
  const date = created(r);
  const name = title(r, lang);
  const people = speakers(r.transcript_segments, lang);
  const withTranscript = hasTranscript(r);
  const transcriptLink = (label: string) => `[[${ctx.transcriptBase}|${label}]]`;
  let body = frontmatter([
    ['date', localDateTime(date, ctx.timezone)],
    ['duration', yamlString(formatDuration(r.duration_seconds, lang))],
    ['speakers', people.length ? yamlList(people) : undefined],
    ['transcript', withTranscript ? yamlString(transcriptLink(t('note.transcriptLink', {}, lang))) : undefined],
    ['tags', '[loxovi]'],
    ['aliases', yamlList([name])],
    ['cssclasses', '[loxovi-note]'],
    ...technical(r, ctx, 'summary'),
  ]);
  const meta = [summaryDate(date, ctx.timezone, lang), formatDuration(r.duration_seconds, lang)];
  if (withTranscript) meta.push(transcriptLink(t('note.viewTranscript', {}, lang)));
  body += `\n# ${escapeInline(name)}\n\n${meta.join(' · ')}\n\n`;
  const summary = neutralizeMarkers(r.summary ?? '').trim();
  if (summary) body += `## ${t('note.summary', {}, lang)}\n\n${summary}\n\n`;
  const items = (r.summary_meta?.action_items ?? []).filter(i => i && typeof i.text === 'string' && i.text.trim());
  if (items.length) body += `## ${t('note.actionItems', {}, lang)}\n\n${items.map(i => actionItem(i, lang)).join('\n')}\n\n`;
  return body;
}

type Paragraph = { label: string; start: number; texts: string[] };

/** Join sentence fragments: a space between Latin words, nothing between CJK text. */
export function joinText(parts: string[]): string {
  let out = '';
  for (const raw of parts) {
    const part = raw.replace(/\s+/g, ' ').trim();
    if (!part) continue;
    if (out && /[\p{Script=Latin}\p{N},.;:!?%)"'’”]$/u.test(out) && /^[\p{Script=Latin}\p{N}("'‘“]/u.test(part)) out += ' ';
    out += part;
  }
  return out;
}

/** Plain text without timing: paragraphs of up to 5 sentences or about 200 characters. */
export function sentenceParagraphs(text: string): string[] {
  const sentences = splitParagraphSentences(text.replace(/\r\n?/g, '\n')).map(s => s.trim()).filter(Boolean);
  const out: string[] = [];
  let current: string[] = [];
  for (const sentence of sentences) {
    current.push(sentence);
    const length = joinText(current).length;
    if (current.length >= 5 || length >= 200) { out.push(joinText(current)); current = []; }
  }
  if (current.length) out.push(joinText(current));
  return out;
}

export function transcriptBody(r: Recording, lang: Lang): { body: string; speakerCount: number; timed: boolean } {
  const segments = (r.transcript_segments ?? [])
    .filter(s => s && typeof s.text === 'string' && s.text.trim() && Number.isFinite(s.start_ms))
    .slice().sort((a, b) => a.start_ms - b.start_ms);
  if (!segments.length) {
    const paragraphs = sentenceParagraphs(r.transcript ?? '').map(escapeParagraph).filter(Boolean);
    return { body: `*${t('note.noSpeakerData', {}, lang)}*\n\n${paragraphs.join('\n\n')}${paragraphs.length ? '\n\n' : ''}`, speakerCount: 0, timed: false };
  }
  const end = Math.max(Math.round((r.duration_seconds || 0) * 1000), ...segments.map(s => Number.isFinite(s.end_ms) ? s.end_ms : s.start_ms));
  const long = end >= 3_600_000;
  const people = speakers(segments, lang);
  const bySpeaker = people.length >= 2;
  const run = bySpeaker ? SPEAKER_RUN : TIME_ONLY_RUN;
  const label = (s: Segment) => bySpeaker ? (s.speaker_index > 0 ? speakerLabel(s.speaker_index, s.speaker_name, lang) : '') : '';
  const blocks: string[] = [];
  let paragraph: Paragraph | undefined;
  let lastBoundary = 0;
  const flush = () => {
    if (!paragraph) return;
    const text = escapeParagraph(joinText(paragraph.texts));
    if (text) {
      const clock = offsetClock(paragraph.start, long);
      const head = paragraph.label ? `**${escapeInline(paragraph.label)}** · ${clock}` : `**${clock}**`;
      blocks.push(`${head}\n${text}`);
    }
    paragraph = undefined;
  };
  for (const s of segments) {
    const boundary = Math.floor(s.start_ms / TEN_MINUTES) * TEN_MINUTES;
    if (boundary > lastBoundary) {
      flush();
      blocks.push(`### ${offsetClock(boundary, long)}`);
      lastBoundary = boundary;
    }
    const who = label(s);
    if (paragraph && (paragraph.label !== who || s.start_ms - paragraph.start >= run)) flush();
    if (!paragraph) paragraph = { label: who, start: s.start_ms, texts: [] };
    paragraph.texts.push(s.text);
  }
  flush();
  return { body: `${blocks.join('\n\n')}\n\n`, speakerCount: bySpeaker ? people.length : 0, timed: true };
}

export function renderTranscript(r: Recording, ctx: NoteContext): string {
  const { lang } = ctx;
  const date = created(r);
  const name = title(r, lang);
  const people = speakers(r.transcript_segments, lang);
  const suffix = t('note.transcriptSuffix', {}, lang);
  const { body, speakerCount } = transcriptBody(r, lang);
  let out = frontmatter([
    ['date', localDateTime(date, ctx.timezone)],
    ['duration', yamlString(formatDuration(r.duration_seconds, lang))],
    ['speakers', people.length ? yamlList(people) : undefined],
    ['summary', yamlString(`[[${ctx.summaryBase}|${linkAlias(name)}]]`)],
    ['tags', '[loxovi]'],
    ['aliases', yamlList([`${name} · ${suffix}`])],
    ['cssclasses', '[loxovi-note, loxovi-transcript]'],
    ['publish', 'false'],
    ...technical(r, ctx, 'transcript'),
  ]);
  const meta = [`[[${ctx.summaryBase}|${t('note.backToSummary', {}, lang)}]]`, transcriptDate(date, ctx.timezone, lang), formatDuration(r.duration_seconds, lang)];
  if (speakerCount >= 2) meta.push(t('note.speakerCount', { count: speakerCount }, lang));
  out += `\n# ${escapeInline(name)} · ${suffix}\n\n${meta.join(' · ')}\n\n${body}`;
  return out;
}
