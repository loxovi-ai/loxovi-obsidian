# Changelog

Each version's section is used as its GitHub release notes.

## 0.6.2 — 2026-12-21

- Settings now appear in Obsidian's settings search (Obsidian 1.13 and later).
  The settings page looks and works as before; older Obsidian versions keep
  the previous page.
- Timers use `window.setTimeout`, so they keep working in pop-out windows.
- Styles no longer use `!important`.
- README: explains why the plugin looks through the whole vault (to find its
  own notes by their `loxovi_id` property) and when it writes to the
  clipboard (only **Copy wikilink**; it never reads the clipboard).

中文：

- 在 Obsidian 1.13 及以上版本，插件设置可以在设置搜索里找到；设置页的样子和用法不变，
  旧版本 Obsidian 仍用原来的设置页。
- 定时器改用 `window.setTimeout`，在弹出的独立窗口里也能正常工作。
- 样式不再使用 `!important`。
- README 说明了插件为什么要查看整个库（按 `loxovi_id` 属性找到自己的笔记），
  以及什么时候写剪贴板（只有“复制双链”；从不读取剪贴板）。

## 0.6.1 — 2026-12-20

First public release.

- Saves each loxovi recording as two linked notes: a summary with action
  items, and a transcript with speakers and timestamps.
- Connect with a QR code from the loxovi app, or with email and password.
- Recordings panel with search, a chosen sync range, and one writing device
  per vault.
- Interface and notes in English or Chinese.
- Desktop only for now.

中文：首个公开版本。每条 loxovi 录音存成两篇互相链接的笔记（总结和待办、带说话人和时间的原文）；
用 loxovi App 扫码或邮箱密码连接；录音面板支持搜索，可选同步范围，一个库只有一台写入设备；
界面和笔记支持中文和英文；目前只支持桌面版。
