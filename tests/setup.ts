// Node has no `window`. The plugin calls window.setTimeout / window.clearTimeout
// (popout-window safe in Obsidian); in tests they are Node's own timers.
const g = globalThis as unknown as { window?: unknown };
g.window ??= globalThis;
