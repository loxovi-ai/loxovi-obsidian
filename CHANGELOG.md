# Changelog

Each version's section is used as its GitHub release notes.

## 0.7.0 — 2026-12-31

- The plugin now connects to `https://api.loxovi.ai`, the new address of the
  same loxovi service. If you update from 0.6.2 with its default address, you
  stay signed in and sync continues where it stopped. Settings and note folders
  stay the same, and no note is downloaded again or rewritten because of the
  new address. A custom server address is left as it is.
- Notes you already have keep the previous address in their hidden
  `loxovi_origin` property; new notes get the new one. Both work the same.
- Most people have nothing to do. You may need to act if:
  - your firewall, proxy or company network only allows listed addresses: add
    `api.loxovi.ai`, or sync can fail or stay paused;
  - the plugin says the connection is no longer valid, before or after the
    update: choose **Reconnect** on the same device and sign in to the same
    account. Don't disconnect first, or sync starts over;
  - you use the plugin on several computers: update it on each one.
- To connect with the QR code, keep using the loxovi app as before. The code
  still contains the previous address, because current versions of the app
  expect it; the plugin itself no longer connects to that address.
- When a proxy, firewall or sign-in page blocks access, sync now waits, tries
  again and goes on by itself. Only when loxovi itself says that the connection
  has expired, was disconnected or isn't allowed do you need to reconnect.
- Signing in by email now uses a code sent to your email, like the loxovi app,
  instead of a password. Use the email you sign in to the app with; if you use
  Sign in with Apple there, connect with the QR code. If an email had no loxovi
  account, the server creates an empty one; the plugin tells you and doesn't
  connect to it.
- If the server doesn't confirm that a cloud connection has ended (when you
  disconnect, connect again, or a sign-in doesn't finish), the plugin now says
  so. Check **Connected apps** in the loxovi app and tap **Disconnect** if it is
  still there.
- Closing the connect dialog, or switching to the QR code, now cancels an email
  sign-in that is still running. Your current connection and sync progress are
  kept.
- Fixed: connecting again while a slow **Disconnect** was still finishing could
  remove the new connection and its sync progress.
- Fixed: the notice that the connection is no longer valid stayed on screen
  after you reconnected or disconnected in settings or the panel.
- Fixed: after the plugin was updated, or turned off and on, the old copy could
  still act on a late answer and undo a new connection or its sync progress.
- Settings and README now explain which language summaries are written in: the
  **Summary language** set in the loxovi app, or the recording's language if it
  was never set. Summaries themselves have not changed.

中文：

- 插件改为连接 `https://api.loxovi.ai`，这是同一个 loxovi 服务的新地址。从使用默认地址的 0.6.2
  升级，登录状态保留，同步从原来的进度继续；设置和笔记文件夹不变，也不会因为换地址重新下载或
  改写笔记。自定义的服务器地址保持不变。
- 已有的笔记在隐藏属性 `loxovi_origin` 里仍保留以前的地址，新笔记写新地址，两种用起来没有区别。
- 大多数人不需要做任何事。下面几种情况可能需要你操作：
  - 防火墙、代理或公司网络只放行指定地址：请加上 `api.loxovi.ai`，否则同步可能失败或一直暂停；
  - 升级前或升级后，插件提示连接已失效：请在原来的设备上点**重新连接**，登录同一个账号。
    不要先断开，否则同步会从头开始；
  - 在几台电脑上使用插件：每台都要更新。
- 扫码连接的方法不变，继续用 loxovi App 扫。二维码里仍带着以前的地址，因为现有版本的 App
  需要它；插件自己不再连接那个地址。
- 访问被代理、防火墙或网络登录页挡住时，同步现在会等一会儿再试，恢复后自动继续。只有 loxovi
  明确答复连接已过期、被断开或没有权限时，才需要重新连接。
- 邮箱登录改用发到邮箱的验证码，和 loxovi App 一样，不再用密码。请填你登录 App 用的邮箱；
  在 App 里用 Apple 登录的，请用扫码连接。如果这个邮箱原来没有 loxovi 账号，服务器会新建一个
  空账号，插件会告诉你，并且不连接它。
- 断开连接、重新连接或登录没有完成时，如果服务器没有确认云端连接已断开，插件现在会提示你。
  请到 loxovi App 的**已连接的应用**里检查，还在的话请点**断开连接**。
- 邮箱登录还没完成时关掉连接窗口，或切换到扫码，现在会取消这次登录，原来的连接和同步进度保留。
- 修复：**断开**还没处理完时又重新连接，新的连接和同步进度可能被清掉。
- 修复：在设置页或面板里重新连接或断开后，“连接已失效”的提示仍留在屏幕上。
- 修复：更新插件或关掉再打开后，旧的插件收到迟到的回答时，可能把新的连接或同步进度改回去。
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
