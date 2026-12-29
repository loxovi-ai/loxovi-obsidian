// A note is: generated section · checksum marker · personal-notes marker · the
// user's own text. The plugin rewrites the generated section only while its
// checksum matches; everything after the personal-notes marker is never touched.
import { UserError } from './i18n';
import { keptOrigin } from './origin';

export const PERSONAL = '<!-- loxovi:personal-notes -->';
const CHECKSUM = /\n<!-- loxovi:sha256:([a-f0-9]{64}) -->\n<!-- loxovi:personal-notes -->\n/;
const TASK = /^(\s*[-*+] )\[([^\]\n])\]( |$)/gm;

export interface Files {
  read(path: string): Promise<string | null>;
  create(path: string, body: string): Promise<void>;
  /** Must compare the freshly read value inside Vault.process, then replace. */
  replace(path: string, before: string, after: string): Promise<void>;
}

export async function digest(value: string): Promise<string> {
  const result = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(result), b => b.toString(16).padStart(2, '0')).join('');
}

/** Ticking a task is not an edit: every [x], [/], [-]… counts as [ ]. */
export function normalizeChecks(text: string): string {
  return text.replace(TASK, '$1[ ]$3');
}

/**
 * A task line without its due date: "（12月19日）" and " (Dec 19)" are the
 * same task in the two note languages, and a changed due date is still the
 * same task.
 */
export function taskText(rest: string): string {
  return rest.replace(/(?:（[^（）\n]*）| \([^()\n]*\))\s*$/u, '').trimEnd();
}

/**
 * Copy the user's task states from the old generated text onto the new one.
 * A task matches the same line first; failing that, the same task text with
 * the due date ignored, so ticks survive a re-export in the other note
 * language. Each old state is used once, in order.
 */
export function carryChecks(previous: string, next: string): string {
  const states: { exact: string; loose: string; state: string; used: boolean }[] = [];
  for (const line of previous.split('\n')) {
    const match = /^(\s*[-*+] )\[([^\]\n])\]( .*|)$/.exec(line);
    if (!match || match[2] === ' ') continue;
    states.push({ exact: match[1] + match[3], loose: match[1] + taskText(match[3]), state: match[2], used: false });
  }
  if (!states.length) return next;
  const lines = next.split('\n');
  const tasks = lines.map(line => /^(\s*[-*+] )\[ \]( .*|)$/.exec(line));
  const take = (i: number, found: typeof states[number] | undefined) => {
    if (!found) return;
    found.used = true;
    lines[i] = `${tasks[i]![1]}[${found.state}]${tasks[i]![2]}`;
    tasks[i] = null;
  };
  tasks.forEach((m, i) => { if (m) take(i, states.find(s => !s.used && s.exact === m[1] + m[2])); });
  tasks.forEach((m, i) => { if (m) take(i, states.find(s => !s.used && s.loose === m[1] + taskText(m[2]))); });
  return lines.join('\n');
}

export async function wrap(generated: string, myNotes: string): Promise<string> {
  return `${generated}\n<!-- loxovi:sha256:${await digest(normalizeChecks(generated))} -->\n${PERSONAL}\n\n## ${myNotes}\n\n`;
}

export type Split = { generated: string; personal: string; intact: boolean; checksum: string };
export async function split(value: string): Promise<Split | null> {
  const match = CHECKSUM.exec(value);
  if (!match || match.index === undefined) return null;
  const generated = value.slice(0, match.index);
  return { generated, personal: value.slice(match.index + match[0].length), checksum: match[1],
    intact: await digest(normalizeChecks(generated)) === match[1] };
}

export function frontmatterValue(text: string, key: string): string | undefined {
  const end = text.startsWith('---\n') ? text.indexOf('\n---', 4) : -1;
  if (end < 0) return undefined;
  const match = new RegExp(`^${key}: (.*)$`, 'm').exec(text.slice(4, end));
  if (!match) return undefined;
  const raw = match[1].trim();
  try { return raw.startsWith('"') ? JSON.parse(raw) as string : raw; } catch { return raw; }
}

/** The incoming text with the loxovi_origin an existing note should keep. */
function keepOrigin(generated: string, before: string): string {
  const incoming = frontmatterValue(generated, 'loxovi_origin');
  if (incoming === undefined) return generated;
  const kept = keptOrigin(incoming, frontmatterValue(before, 'loxovi_origin'));
  return kept === incoming ? generated : generated.replace(/^loxovi_origin: .*$/m, () => `loxovi_origin: ${JSON.stringify(kept)}`);
}

export function revisionOf(text: string): number {
  const value = Number(frontmatterValue(text, 'loxovi_revision'));
  return Number.isFinite(value) ? value : -1;
}

export type WriteResult = 'created' | 'updated' | 'unchanged' | 'skipped' | 'conflict';
export type WriteOptions = { myNotes: string; force?: boolean };

/**
 * Write one generated section to `path`.
 * - new file → create.
 * - existing file → it keeps its loxovi_origin (see keptOrigin).
 * - existing revision ≥ incoming (and not a forced re-export) → skip; covers a
 *   note already written by another device.
 * - same text (ignoring task states) → unchanged.
 * - intact checksum (whoever wrote it) → rewrite, keeping task states and the user's notes.
 * - edited generated section → leave it, save the new version under _conflicts/.
 */
export async function writeNote(files: Files, path: string, generated: string, options: WriteOptions): Promise<WriteResult> {
  const before = await files.read(path);
  if (before === null) { await files.create(path, await wrap(generated, options.myNotes)); return 'created'; }
  generated = keepOrigin(generated, before);
  const existing = await split(before);
  if (!options.force && existing && revisionOf(existing.generated) >= revisionOf(generated) && revisionOf(generated) >= 0) return 'skipped';
  if (existing && normalizeChecks(existing.generated) === normalizeChecks(generated) && existing.intact) return 'unchanged';
  if (existing?.intact) {
    const carried = carryChecks(existing.generated, generated);
    const fresh = await wrap(carried, options.myNotes);
    const prefix = fresh.slice(0, fresh.indexOf(PERSONAL) + PERSONAL.length + 1);
    await files.replace(path, before, prefix + existing.personal);
    return 'updated';
  }
  // Never overwrite a locally edited generated section (including edited
  // frontmatter or missing markers). The copy name is deterministic so a
  // replay after a crash doesn't duplicate the same incoming version.
  const slash = path.lastIndexOf('/');
  const basename = path.slice(slash + 1).replace(/\.md$/, '');
  const conflictDir = `${path.slice(0, slash)}/_conflicts`;
  const key = (await digest(normalizeChecks(generated))).slice(0, 16);
  const incoming = await wrap(generated, options.myNotes);
  for (let attempt = 0; attempt < 100; attempt++) {
    const conflict = `${conflictDir}/${basename}-${key}${attempt ? `-${attempt}` : ''}.md`;
    const saved = await files.read(conflict);
    if (saved === null) { await files.create(conflict, incoming); return 'conflict'; }
    const previous = await split(saved);
    if (previous?.intact && normalizeChecks(previous.generated) === normalizeChecks(generated)) return 'unchanged';
  }
  throw new UserError('error.tooManyConflicts', {}, 'Too many edited conflict copies. Resolve this recording before retrying.');
}

/**
 * Re-sign an intact note as written by `device` (used when this device takes
 * over syncing, so the previous writer can see the hand-over). Returns null
 * when the note is not intact or already carries the device.
 */
export async function restamp(text: string, device: string, myNotes: string): Promise<string | null> {
  const parts = await split(text);
  if (!parts?.intact) return null;
  const line = /^loxovi_device: .*$/m;
  if (!line.test(parts.generated)) return null;
  const generated = parts.generated.replace(line, `loxovi_device: ${JSON.stringify(device)}`);
  if (generated === parts.generated) return null;
  const fresh = await wrap(generated, myNotes);
  return fresh.slice(0, fresh.indexOf(PERSONAL) + PERSONAL.length + 1) + parts.personal;
}
