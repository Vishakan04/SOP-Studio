# SOP Studio

A Windows desktop app for capturing, annotating, and documenting step-by-step technical
procedures — screen recording + screenshots + AI-written captions → a polished Word/PDF/HTML
document, with almost no manual writing required.

For a plain-English "how do I use this" guide, see **[USER_GUIDE.md](./USER_GUIDE.md)**.
For installing a built copy, see **[INSTALL.md](./INSTALL.md)**.
This document is the technical one: architecture, stack, data format, and how to build it.

## Stack

- **Electron 43** — desktop shell. Main process (`electron/`) owns everything native: window
  lifecycle, the global capture hotkey, screen/window capture, file I/O, AI calls, OCR, and all
  document export. The renderer never touches the filesystem or an API key directly.
- **React 19 + Tailwind 4** (`src/`) — the UI. State lives in a single Zustand store
  (`src/lib/store.js`); there's no router, just a `view` flag (`'editor' | 'review'`).
- **Vite 8** — renderer bundler/dev server.
- **`docx` / `pdfkit` / `sharp`** — the three export engines (Word, PDF, and image compositing
  shared by both).
- **`tesseract.js`** — local, offline OCR (the OCR tool and, indirectly, nothing else — AI
  captioning uses OpenAI's vision model instead, not Tesseract).
- **`openai`** — GPT-4o vision for auto-generated step captions.
- **`uiohook-napi`** — global mouse-click hook (native, N-API) that drives click-to-capture
  during a recording session.
- **`active-win`** — reads which window currently has OS focus, used to scope captures to a
  single selected window instead of the whole desktop.
- **`electron-store`** — all persisted settings/config (`%APPDATA%/sop-studio-app/*.json`).
- **`electron-updater`** — wired up and functional, but the publish feed URL in `package.json`
  is a placeholder (`updates.example.com`) — auto-update is inert until a real feed exists.

Note: `fabric` is listed in `package.json` but is **not actually used** anywhere in the current
code — the annotation editor (`CanvasEditor.jsx`) is a hand-rolled pure CSS-transform viewer
(image at natural size in a "stage" div, pan/zoom via a single `translate()+scale()` transform,
annotation overlays as percentage-positioned children). It's a safe, unused dependency to drop
in a future cleanup pass.

## Architecture

```
┌─────────────────────────┐        ┌──────────────────────────────┐
│   Renderer (src/)        │  IPC   │   Main process (electron/)    │
│   React + Zustand        │◄──────►│   window.sop.* via preload.cjs │
│   No fs/network access   │        │   Owns: capture, AI, OCR,     │
│                           │        │   export, config, updater    │
└─────────────────────────┘        └──────────────────────────────┘
```

- **`electron/preload.cjs`** exposes a single `window.sop.*` object into the renderer via
  `contextBridge` (`contextIsolation: true`, `nodeIntegration: false`). Every renderer→main call
  goes through this one narrow, explicit surface — see the [IPC reference](#ipc-reference) below.
- **`electron/main.js`** owns the `BrowserWindow`, the global hotkey (`globalShortcut`), and
  every `ipcMain.handle(...)` registration. It's intentionally a thin router — actual logic lives
  in `electron/ipc/*.js`.
- **`electron/ipc/`** — one file per concern: `capture.js` (screenshots), `recording.js`
  (click-to-capture session + floating overlay), `ai.js` (GPT-4o captioning), `ocr.js`
  (Tesseract), `project.js` (save/load), `docx-export.js` / `pdf-export.js` / `html-export.js`.
- **`src/lib/store.js`** — the entire app's state: `steps` (the ordered list of everything in
  the document), `meta` (title-page fields), undo/redo stacks, reorder history, OCR clipboard,
  and various UI flags (`tool`, `view`, `theme`, `isRecording`, ...).
- **`src/lib/richCaption.js`** — parses/serializes the small controlled HTML vocabulary
  (`<b>`, `<u>`, `<i>`, `<span style="color;font-family">`) used for image captions. Imported by
  *both* the renderer (`CaptionBar`) and the main-process exporters, so there's exactly one
  parser for the format, not two that could drift apart.

## Directory structure

```
electron/
  main.js              # window lifecycle, global hotkey, all ipcMain handlers
  preload.cjs           # contextBridge -> window.sop.*
  config.js             # electron-store instance + recent-projects helpers
  updater.js             # electron-updater wiring
  tessdata/              # bundled Tesseract English language data (OCR)
  ipc/
    capture.js           # single-screenshot capture (desktopCapturer)
    recording.js         # click-to-capture session, floating overlay, window-scoping
    ai.js                # GPT-4o vision captioning
    ocr.js                # Tesseract text recognition
    project.js            # .sop save/load
    docx-export.js         # Word export + shared annotated-image renderer
    pdf-export.js           # PDF export
    html-export.js           # standalone self-contained HTML slideshow export
src/
  App.jsx               # top-level layout, all step-mutation handlers
  OverlayApp.jsx          # the floating recording-overlay window's own tiny React app
  main.jsx / overlay entry
  components/            # one component per UI concern (see Feature guide below)
  lib/
    store.js              # Zustand store
    richCaption.js          # rich-caption HTML parser/serializer (shared with main process)
    recorder.js              # renderer-side MediaRecorder wrapper for the session video
    fileUrl.js                # file:// URL helper with cache-busting for in-place edits
```

## Feature guide (technical notes)

- **Capturing a step** — two independent trigger paths, each with its own debounce so neither
  can suppress the other: (1) a left mouse-click anywhere on screen while a recording session is
  active (`electron/ipc/recording.js`, via `uiohook-napi`), scoped to the selected screen/window
  region if one was picked in `SourcePickerDialog`; (2) the configurable global hotkey (`F8` by
  default), which works with or without an active recording session.
- **Recording source** — choose an entire screen, one OS window, or a browser page opened in a
  dedicated SOP Studio window. The browser-page video and screenshots capture that page's
  web contents; existing Chrome/Edge tabs must be moved into their own window before choosing
  them. Window clicks and hotkeys are accepted only while the selected native window handle is
  focused. A selected region crops both the video and screenshots.
- **Typing captions** — optional for OS windows/screens and enabled by default for SOP Studio
  browser pages. After a short pause in typing, the app captures a screenshot and records the
  entered text in its caption. Browser-page password fields are excluded. External-window typing
  uses English key events and cannot detect password fields or reliably capture paste/IME input.
- **Annotation tools** (`CanvasEditor.jsx`) — Select / Crop / Box (highlight) / Blur (redaction)
  / OCR. All coordinates are stored normalized (0–1) relative to the image, so they're
  resolution-independent and survive in-place crops. The left zoom rail can lock the image view
  while boxes and blur regions remain editable.
- **AI captioning** (`electron/ipc/ai.js`) — sends the **full screenshot** (downscaled to a
  1280px long edge, recompressed to JPEG) to GPT-4o, not a tight crop, so the model has enough
  surrounding context to tell a button from a text field. When a step has 2+ highlight boxes, a
  small numbered badge is drawn at each box's own top-left corner so the model knows which
  highlighted region maps to which sequential action, and is instructed to describe each as
  either a click or a type action (merging an obvious click-then-type pair into one sentence).
- **OCR** (`electron/ipc/ocr.js`) — fully local/offline via `tesseract.js`, for reading exact
  on-screen text (e.g. matching spelling in a demo) without calling any external API. Every
  successful read is also kept in a running **OCR Clipboard** (Toolbar's 📋 icon) so text isn't
  lost once its popup is closed.
- **Step types** — `title` (cover page, edits `meta` fields directly), `header` (section
  divider), `image` (a screenshot + rich caption + annotations), `code` and `note` (free-form
  multi-line text, edited via `BlockEditor.jsx`'s plain `<textarea>` — deliberately *not* the
  rich-HTML format `image` captions use, since both exporters already read these two types' text
  raw).
- **Reorder history** — every drag-and-drop reorder is logged (`store.js`'s `history`) with a
  message anchored to the screenshot's permanent `shotSeq` (assigned once at capture, so it
  stays meaningful across multiple reorders), and persisted into the `.sop` file so it survives
  a reload.
- **Undo/redo** — snapshots `{steps, meta}` on `pushUndoSnapshot()`, called explicitly at the
  start of a user action (not on every keystroke/drag-pixel) to keep the stack meaningful.
- **Preview / slideshow** (`ReviewPage.jsx`) — a from-scratch "replay" of only the image steps,
  with a synthesized cursor gliding between each step's highlight box — no video processing
  involved, purely CSS transforms driven by the stored annotation coordinates.
- **Exports** — DOCX (`docx`), PDF (`pdfkit`), and a standalone self-contained HTML slideshow
  (image steps only, by design). All three share `renderAnnotatedImage()` (in `docx-export.js`)
  to flatten highlight boxes/blur/border onto the actual pixels identically.

## Project data format

A project is a folder:

```
<Lesson>_<Demo>/
  project.sop            # JSON: { meta, steps, nextShotSeq, history }
  Files/
    Screenshots/           # captured/edited PNGs
    session.webm            # background session recording (subsequent sessions are numbered)
```

`.sop` is plain JSON under an app-specific extension (not a proprietary binary format) — opening
an older `project.json` still works, no migration step needed. `meta` holds the title-page
fields (lesson/demo/title/objective/tools/prerequisites). `steps` is the ordered array described
above.

## Development

```bash
npm install
npm run dev        # Vite dev server + Electron, concurrently
```

## Building the installer

```bash
npm run dist        # vite build + electron-builder (NSIS installer)
```

Produces `release/SOP Studio Setup <version>.exe`, unsigned (see INSTALL.md for what that means
for end users). **Known gotcha on some Windows machines:** electron-builder's very first step
(extracting Electron's own runtime into `release/win-unpacked`) can occasionally fail with
`EPERM: operation not permitted, rename ... win-unpacked.tmp -> win-unpacked` — this is Windows
Defender's real-time scan transiently locking the freshly-extracted `electron.exe`, not a bug in
this project. Deleting `release/win-unpacked.tmp` and retrying usually clears it; adding this
project folder (and `%LOCALAPPDATA%\electron-builder\Cache`) as a Windows Defender exclusion
fixes it reliably but needs administrator rights.

## IPC reference

Every renderer call goes through `window.sop.*` (defined in `electron/preload.cjs`), one thin
wrapper per `ipcMain.handle(...)` channel in `electron/main.js`. Grouped by concern:

| Group | Channels |
|---|---|
| Config | `config:get`, `config:set` |
| Dialogs | `dialog:pickDirectory`, `dialog:pickProjectFile`, `dialog:pickSaveDocx/Html/Pdf`, `dialog:pickImage` |
| Project | `project:create`, `project:save`, `project:load`, `project:getRecents`, `project:removeRecent`, `project:listFiles`, `project:importImage` |
| Capture | `capture:now`, `capture:setHotkey`, `capture:hotkey` (event) |
| AI | `ai:caption`, `ai:processText` |
| OCR | `ocr:recognize` |
| Export | `export:docx`, `export:html`, `export:pdf` |
| Recording | `recording:start`, `recording:listSources`, `recording:getState`, `recording:appendVideoChunk`, `recording:notifyStep`, `recording:finish` |
| Overlay | `overlay:togglePause`, `overlay:stop`, `overlay:update` (event) |
| Update | `update:check`, `update:download`, `update:install`, plus `update:available/none/error/progress/downloaded` events |
| Misc | `util:readImageDataUrl`, `util:cropImage`, `util:openPath`, `util:getAppVersion`, `util:getHotkeyStatus`, `util:debugLog` |

## License

MIT — see [LICENSE](./LICENSE).
