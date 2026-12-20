// One writer per vault (proposal §6). Only note fields that travel with the
// vault are used: loxovi_device and the file's modification time.
//
// A device signs the notes it writes with `<platform>-<random>`. It draws a
// new random part every time it becomes the writer, so a take-over is always a
// device ID nobody has seen before. That lets the new writer ignore the old
// writer's last few writes (made before it noticed), while the old writer
// yields as soon as it sees the new ID.

export type Platform = 'mac' | 'windows' | 'linux' | 'iphone' | 'ipad' | 'android';
const LABELS: Record<Platform, string> = { mac: 'Mac', windows: 'Windows', linux: 'Linux', iphone: 'iPhone', ipad: 'iPad', android: 'Android' };
const WEEK = 7 * 86_400_000;

export function newDeviceId(platform: Platform, random: (bytes: Uint8Array) => Uint8Array = b => crypto.getRandomValues(b)): string {
  const bytes = random(new Uint8Array(2));
  return `${platform}-${Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')}`;
}

/** "mac-3f9c" → "Mac". The random part is never shown. */
export function deviceName(id: string | undefined): string | undefined {
  if (!id) return undefined;
  return LABELS[id.slice(0, id.lastIndexOf('-')) as Platform];
}

export type Stamp = { id: string; kind: string; device: string; revision: number; mtime: number };

const foreign = (n: Stamp, mine: readonly string[]) => !!n.device && !mine.includes(n.device);

/** The most recent writer other than this device. */
export function latestOtherWriter(notes: Stamp[], mine: readonly string[]): string | undefined {
  let best: Stamp | undefined;
  for (const n of notes) if (foreign(n, mine) && (!best || n.mtime > best.mtime)) best = n;
  return best?.device;
}

/** On connect: this device writes unless another device wrote a loxovi note in the last 7 days. */
export function decideOnConnect(notes: Stamp[], mine: readonly string[], now: number): { writer: boolean; other?: string } {
  const recent = notes.filter(n => n.mtime >= now - WEEK && foreign(n, mine));
  return recent.length ? { writer: false, other: latestOtherWriter(recent, mine) } : { writer: true };
}

/** Device IDs present in the vault (recorded when this device becomes the writer). */
export function devicesIn(notes: Stamp[], mine: readonly string[]): string[] {
  return [...new Set(notes.filter(n => foreign(n, mine)).map(n => n.device))].sort();
}

/**
 * Before each sync the writer checks for a note signed, after it became the
 * writer, by a device ID it has never seen. Users editing notes or ticking
 * tasks never change loxovi_device, so that never looks like a take-over.
 */
export function detectTakeover(notes: Stamp[], mine: readonly string[], seen: readonly string[], writerSince: number): string | undefined {
  let found: Stamp | undefined;
  for (const n of notes) {
    if (!foreign(n, mine) || seen.includes(n.device) || n.mtime <= writerSince) continue;
    if (!found || n.mtime > found.mtime) found = n;
  }
  return found?.device;
}
