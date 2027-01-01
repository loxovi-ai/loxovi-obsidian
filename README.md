# loxovi for Obsidian (0.7.0)

English · [简体中文](README.zh-CN.md)

Saves each loxovi recording as two linked Markdown notes: a **summary** and a
**transcript**. Requires **Obsidian 1.11.4+**. Sync runs while Obsidian is open
and catches up on the next launch.

## Before you install: account, network and privacy

- **Desktop only for now.** This version runs on Obsidian for macOS, Windows
  and Linux. Phone and tablet support will come in a later version.
- **Optional payments.** The plugin itself is free and has no purchases inside
  it, but it only works with a **loxovi recorder card (sold separately)** and a
  **loxovi account**.
- **Network use.** The plugin talks to one server only, the loxovi API at
  `https://api.loxovi.ai`, over HTTPS. It is needed to:
  - sign in (QR code pairing with the loxovi app, or a code sent to your email),
  - list your recordings and download each one's title, summary, action items
    and transcript,
  - end the connection when you choose **Disconnect**.

  The QR code is drawn on your device; no other service is contacted.
- **What is synced, and where it is stored.** Data only flows **from** your
  loxovi account **into** your vault. The plugin never uploads your notes or
  any other vault content.
  - Notes are written as Markdown files in the vault folder you choose
    (default `loxovi/`). If you sync your vault (Obsidian Sync, iCloud, Git…),
    those notes travel with it like any other note.
  - The connection token is kept in Obsidian's SecretStorage on this device,
    never in the vault. When you sign in by email, the address and the code are
    used once to create the connection and are never stored.
  - Device-only state (sync position, settings for this device) is kept in the
    vault's device-local storage under `loxovi-v1`. The sync range and note
    language are in the plugin's `data.json`.
  - When you connect, the server records the connection with a name such as
    "Obsidian · Mac" so you can see and disconnect it in the loxovi
    app. The Android app can't disconnect it yet; write to hello@loxovi.ai
    instead.
- **What it reads in your vault.** To find its own notes, the plugin goes
  through the vault's Markdown file list and reads each file's frontmatter
  from Obsidian's metadata cache, keeping only notes that carry a
  `loxovi_id`. It does not open or read the content of any other note. It has
  to look at the whole vault, not only the loxovi folder: notes you moved
  elsewhere, notes left in an old folder after you change the folder setting,
  renamed notes, re-export, and keeping your ticked action items all depend
  on finding every loxovi note wherever it is. The folder picker in settings
  also lists the vault's folders while you type.
- **Clipboard.** The plugin only writes to the clipboard when you choose
  **Copy wikilink** on a recording in the panel (right-click menu); it copies
  a wiki link to that recording's note with its title as the display text,
  like `[[note|Recording title]]`. It never reads the clipboard.
- **No telemetry.** The plugin sends no analytics, crash reports or usage data.
  The only requests it makes are the API calls listed above.
- **Privacy policy.** Recordings, transcripts and summaries are stored and
  processed by the loxovi service as described in the
  [loxovi privacy policy](https://loxovi.ai/policies/privacy-policy).

## Language

The plugin has two separate language settings.

- **Language** (top of Settings → loxovi) sets the plugin interface: settings,
  panel, dialogs, commands, notices and errors. The options are **Auto**,
  **中文** and **English**; the default is Auto.
  - Auto follows Obsidian's own language. Any Chinese variant (including
    Traditional Chinese) gives Simplified Chinese; every other language gives
    English.
  - The choice applies to this device only. It takes effect at once, with no
    restart. Command names in the command palette change too.
- **Note language** (in the Notes group) sets the fixed text written into notes,
  such as "Summary", "Transcript", "View transcript", durations and dates. The
  summary text itself uses the **Summary language** set in the loxovi app, or the
  recording's language if it was never set.
  - It is shared by the whole vault (stored in `data.json`), so every device
    writes the same.
  - The first time a device syncs, the note language starts as that device's
    interface language. Vaults that already have notes keep their language.
  - Changing it only affects new notes. To switch existing notes, use
    **Re-export all recordings**. Ticked tasks stay ticked.
  - Read-only devices show the note language but cannot change it.

## Install and connect

1. In Obsidian, open **Settings → Community plugins → Browse**, search for
   **loxovi**, install it and turn it on.

   To install by hand instead, download `main.js`, `manifest.json` and
   `styles.css` from the [latest release](https://github.com/loxovi-ai/loxovi-obsidian/releases/latest) into
   `<vault>/.obsidian/plugins/loxovi/`, or build them yourself with Node 22+
   (`npm ci && npm run package`, which produces `dist/loxovi/` and
   `dist/loxovi-obsidian-<version>.zip`).
2. Open the recordings panel (ribbon waveform icon or **loxovi: Open recordings
   panel**) and choose **Connect**. There are two ways to connect:
   - **QR code (desktop default).** In the loxovi app, go to Me → Connected apps →
     Connect an app, check the confirmation code, and tap **Allow connection**.
   - **Email and code (phone default; "Use email instead" on desktop).** Enter
     the email you sign in to the loxovi app with, choose **Send code**, then
     enter the 6 digits from the email and choose **Connect**. The code is valid
     for 10 minutes; you can ask for another one after a minute. There is no
     password.
     - If you use Sign in with Apple in the loxovi app, connect with the QR code.
     - An email that has no loxovi account gets a new, empty one: the server does
       this, as in the app. The plugin then tells you and doesn't connect to it.

   Each view links to the other ("Use email instead" / "Use QR code instead"), on
   desktop and on phones, so you can always get back to the QR code.

   Connecting with an integration token (`cci_…`) is hidden for now, because the
   loxovi app cannot create tokens yet. The code is still there
   (`SHOW_TOKEN_LOGIN` in `src/connect.ts`).

Every connection requests both summary and transcript; you don't choose the
content. The connection secret is kept in Obsidian SecretStorage. Other
device-only state is stored in the vault's device-local storage under
`loxovi-v1`. Settings shared by the vault (sync range and note language) are in
the plugin's `data.json`.

## Notes

Notes are saved at `Folder/<account-hash>/<UTC-month>/`. Each recording gets
two files:

- `<id>.md` is the summary. It has the title, a date line with a link to the
  transcript, and the server summary exactly as sent, including its
  "标记的重点 / Marked highlights" section.
- `<id>.transcript.md` is the transcript. It has speaker paragraphs with a time
  heading every 10 minutes.
  - With fewer than two speakers, paragraphs use `mm:ss` timestamps.
  - If there are no segments, the transcript is plain-text paragraphs.

Each note:

- has its own checksum and its own **My notes / 我的笔记** section;
- has `publish: false`;
- shows visible properties `date`, `duration`, `speakers`, the link to the
  other note, and `tags`;
- has hidden properties: the `loxovi_*` fields, `aliases` and `cssclasses`. The
  inline title is also hidden, and the tab title shows the recording title.

Output is deterministic: the same input always produces the same bytes. Checkboxes
are normalized before the checksum, so ticking an action item is not treated as
an edit, and a rewrite (including one that changes the note language) keeps your
ticks.

If you edit the generated part of a note, your file is kept. The new version is
written to `_conflicts/`. If a recording is deleted in the cloud, the local notes
are kept.

## Switching and the panel

You can switch between summary and transcript in four ways:

- the header button;
- the **Switch between summary and transcript** command;
- the panel's row button: **Transcript** opens the transcript; while that
  transcript is open the button reads **← Summary** and goes back to the
  summary (clicking the row opens the summary too);
- the file "⋯" menu (top group, next to Reading view / Source mode).

The switch opens in the same tab and restores the scroll position. If the other
note was deleted, a notice offers to recreate it.

The panel lists saved recordings grouped by Today, Yesterday, This week and
Earlier. It searches titles and summaries, highlights matches and loads 50 rows at
a time. Right-clicking a row (long-press on phones) opens a menu. The list comes
from local notes only.

On a phone (once phone support is released), the panel opens in the right
drawer and dialogs open as bottom sheets.

## Timezone

**Settings → loxovi → Timezone** opens a searchable list: the system timezone
first, then UTC, common cities, then every other zone A–Z. Each row shows the
city, the zone ID and the current UTC offset. City names follow the interface
language, and search works with either the Chinese or English name (for
example "北京" or "Beijing").

## Sync range

After connecting, the writer device asks which recordings to sync: the last 7
days, the last 30 days, the last 3 months, everything, or from a chosen date. The
dialog counts processed recordings per day in the note timezone
(`GET /recordings`, 200 per page, 15 s limit; on timeout the counts show "—" and
syncing can still start). Up to 100 recordings defaults to everything, otherwise
to the last 30 days. **Not now** syncs only new recordings.

- The start date is fixed when you confirm (presets do not roll) and is stored
  as `range` in the plugin's `data.json`, so it syncs with the vault.
- The first sync and adding older recordings jump the change feed to its end,
  then download each recording in range once, newest first. Progress is saved
  after each recording; the panel card can pause, resume or **Stop here**, and
  the job continues after Obsidian restarts.
- New recordings created before the start date are skipped. Re-export only
  rewrites recordings in range.
- Change the range in **Settings → loxovi → Sync range**, with **Add older…** at
  the end of the panel list, or with **loxovi: Change sync range**. Widening
  downloads only what is missing. Narrowing keeps existing notes but stops
  updating those outside the range.
- Upgrading from 0.4: a vault 0.4 was already syncing gets the range
  **Everything** (0.4 synced everything). There's no dialog and nothing is
  downloaded or rewritten; change it later with the command or in Settings.
- The estimate uses 0.5 s per recording (twice on phones), then the measured
  speed.

## One writer per vault

Only one device writes notes in a synced vault. Connecting a device makes it the
writer, unless another device has written in the last 7 days. If a newer device
takes over, this device becomes read-only and shows a notice. You can take back
writing in **Settings → loxovi**. Read-only devices still show the panel and the
notes.

## Recovery

- **Sync now** retries straight away.
- Network errors retry after 30 s, doubling each time up to 5 minutes.
- When loxovi says the connection has expired, was disconnected or isn't allowed,
  sync pauses until you reconnect. Reconnect the same account on the same device
  without disconnecting first, and sync continues where it stopped. Any other
  401 or 403 (a proxy or sign-in page, for example) is retried like a network
  error.
- **Re-export all recordings** (writer device only) rewrites every note in the
  sync range with the current folder, timezone and note language. Unedited notes
  are rewritten in place, keeping ticks and your own notes. For notes you edited,
  the new version goes to `_conflicts/`.
- **Disconnect** ends the connection, in the cloud too, and keeps all notes.

## Development

Source and issues: <https://github.com/loxovi-ai/loxovi-obsidian>.


`npm test` covers rendering, escaping, checksums,
conflicts, the two-device writer handover, the panel index and search, sign-in
flows (including the connect dialog never leaving you without a way back to the QR code), the status bar, formatting, timezones and the timezone picker, sync-range counting and
defaults, list-driven history sync with pause and resume, and languages:
interface language detection and override, note-language defaults, byte-for-byte
0.5.0 notes (`tests/fixtures/notes-0.5.0.json`), the zero-rewrite upgrade, ticks
kept across a language change, English plurals, and every text key present in
both languages. `npm run lint` runs Obsidian's official lint rules (`eslint-plugin-obsidianmd`).
`npm run package` type-checks, checks that `manifest.json`,
`package.json` and `versions.json` agree, and builds the zip. Build output in
`dist/` is ignored by Git.

On 2026-12-21, 0.6.2 was tested in Obsidian 1.15.1 (declarative settings,
including settings search), 1.12.7 and 1.11.4 (the `display()` fallback) on
macOS with a temporary profile and vault and a fake connection. `npm test`
loads `tests/setup.ts`, which maps `window` to Node's global so the plugin's
`window.setTimeout` calls run in Node.

On 2026-12-20, 0.6.0 was tested in Obsidian 1.12.7 on macOS with a temporary
profile, a temporary vault and a local fake API, in Chinese and in English,
including a live language switch and an upgrade from 0.5.0. Phone layouts were
tested with `app.emulateMobile`. No production account or personal vault was
used.
