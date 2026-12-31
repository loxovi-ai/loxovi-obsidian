# Changelog

Each version's section is used as its GitHub release notes.

## 0.7.0 — 2026-12-31

- The plugin now connects to `https://api.loxovi.ai`, the new address of the
  same loxovi service. After updating you stay signed in and sync continues
  where it stopped. Your settings and note folders stay the same, and no note
  is downloaded again or rewritten because of the new address.
- You only need to do something if:
  - your firewall, proxy or company network only allows listed addresses: add
    `api.loxovi.ai`, or sync will report that it can't reach the server;
  - you use the plugin on several computers: update it on each one.
- To connect with the QR code, keep using the loxovi app as before. The code
  still contains the previous address, because current versions of the app
  expect it; the plugin itself no longer connects to that address.
- If the cloud connection could not be revoked when you disconnect, or when
  you connect again, the plugin now says so. Revoke it in the loxovi app under
  **Connected apps**.
- Closing the connect dialog, or switching to the QR code, now cancels an email
  sign-in that is still running. Your current connection and sync progress are
  kept.
- Settings and README now explain which language summaries are written in: the
  **Summary language** set in the loxovi app, or the recording's language if it
  was never set. Summaries themselves have not changed.

中文：

- 插件改为连接 `https://api.loxovi.ai`，这是同一个 loxovi 服务的新地址。升级后不用重新登录，
  同步从原来的进度继续；设置和笔记文件夹不变，也不会因为换地址重新下载或改写笔记。
- 只有这两种情况需要你操作：
  - 防火墙、代理或公司网络只放行指定地址：请加上 `api.loxovi.ai`，否则同步会提示连不上服务器；
  - 在几台电脑上使用插件：每台都要更新。
- 扫码连接的方法不变，继续用 loxovi App 扫。二维码里仍带着以前的地址，因为现有版本的 App
  需要它；插件自己不再连接那个地址。
- 断开连接或重新连接时，如果云端的旧连接没能撤销，插件现在会提示你到 loxovi App 的
  **已连接的应用**里撤销。
- 邮箱登录还没完成时关掉连接窗口，或切换到扫码，现在会取消这次登录，原来的连接和同步进度保留。
- 设置页和 README 说明了总结用什么语言写：按 loxovi App 里**总结语言**的设置；没设置过时，
  按录音的语言。总结本身没有变化。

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
