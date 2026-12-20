import type { Files } from '../src/notes';
import type { Recording, Segment } from '../src/render';
import type { Settings } from '../src/sync';

export class MemoryFiles implements Files {
  data = new Map<string, string>();
  async read(path: string) { return this.data.get(path) ?? null; }
  async create(path: string, body: string) { if (this.data.has(path)) throw new Error(`exists: ${path}`); this.data.set(path, body); }
  async replace(path: string, before: string, after: string) {
    if (this.data.get(path) !== before) throw new Error('changed during sync');
    this.data.set(path, after);
  }
}

export const seg = (speaker_index: number, start_s: number, text: string, speaker_name = ''): Segment =>
  ({ speaker: speaker_index ? `spk${speaker_index}` : '', speaker_index, speaker_name, start_ms: start_s * 1000, end_ms: start_s * 1000 + 3000, text });

export function recording(overrides: Partial<Recording> = {}): Recording {
  return {
    id: 'rec_8f2c', title: '产品周会 — Obsidian 插件', created_at: '2026-12-18T02:15:00Z', revision: '7', ready: true, mode: 'both',
    status: 'completed', summary_state: 'completed', duration_seconds: 2700,
    summary: '### 标记的重点\n\n**★ 12:40 第一期范围**\n只做双笔记。\n\n### 决定\n\n- 总结和原文各存一篇笔记，互相链接。',
    summary_meta: { action_items: [{ text: '整理原文排版样例', owner: '林舟', due: '2026-12-19' }, { text: '在 iPhone 上实测', owner: 'Alice', due: '2026-12-22' }] },
    transcript: '我们先过一下 Obsidian 插件。用户一直在要原文。',
    transcript_segments: [seg(1, 12, '我们先过一下 Obsidian 插件。', 'Alice'), seg(2, 31, '用户一直在要原文。'), seg(1, 65, '所以这次原文单独一篇。', 'Alice')],
    ...overrides,
  };
}

export const settings = (overrides: Partial<Settings> = {}): Settings => ({
  folder: 'loxovi', timezone: 'Asia/Shanghai', origin: 'https://api.claw-chip.com', userID: 'user-1', device: 'mac-3f9c', lang: 'zh', ...overrides,
});
