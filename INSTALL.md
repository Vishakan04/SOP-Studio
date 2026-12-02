# SOP Studio — Installation Guide

SOP Studio is a Windows desktop application for capturing, annotating, and
documenting step-by-step technical procedures (screenshots + captions →
a formatted Word document).

**Once installed, see [USER_GUIDE.md](./USER_GUIDE.md) for a complete,
feature-by-feature walkthrough of how to use the app.**

## System requirements

- Windows 10 or 11, 64-bit
- ~300 MB disk space
- No admin rights required for a per-user install (see below)

## Installing

1. Copy `SOP Studio Setup <version>.exe` to the target machine.
2. Double-click to run the installer.
3. **Expected SmartScreen warning:** this build is not code-signed with a
   trusted publisher certificate, so Windows SmartScreen will show
   *"Windows protected your PC."* This is expected for an internally
   distributed tool, not a sign of tampering. Click **More info → Run
   anyway** to proceed.
   - To remove this warning permanently, the organization needs to sign the
     installer with its own Authenticode code-signing certificate and
     re-run `npm run dist` in the project. That is an IT/release-engineering
     step, not something bundled into this build.
4. Choose the install directory (per-user install, no admin rights needed)
   and finish the wizard. A Start Menu entry and desktop shortcut are
   created automatically.

## First run

1. Launch **SOP Studio** from the Start Menu.
2. Click the **⚙ Settings** icon in the sidebar and add:
   - Your lesson/demo metadata (used on the generated document's title page)
   - Your **OpenAI API key**, if you want AI-generated captions (optional —
     the app works without one; captions just won't auto-fill)
   - Your preferred capture hotkey (default: `F8`)
3. Click **Record** (or the blue **📷 Capture Now** button above it). If no
   project is active yet, you'll be asked to pick a folder first — the app
   creates a subfolder there containing your screenshots, a background
   session recording, and a `project.sop` manifest. Everything for that
   session lives in that one folder.
4. Once recording starts, the main window minimizes and a small floating
   timer/step-count overlay appears (always on top) with pause/stop
   controls — that's your recording-is-live indicator.
5. Press the capture hotkey any time while recording (even while working in
   a browser-based lab) to grab a screenshot; the overlay's step count
   updates live. **If a hotkey stops responding**, another already-running
   application on that machine has likely claimed the same key as its own
   global shortcut (this is an OS-level conflict outside the app's
   control) — the app detects this and shows an orange warning banner in
   the sidebar when it happens. Either pick a different hotkey in Settings,
   or just use the **📷 Capture Now** button instead, which always works
   regardless of hotkey state.
6. Click **Stop** on the overlay (or reopen the main window and click Stop)
   to end the session; the main window restores automatically.
7. Use **Export** to generate the final `.docx`.

## Troubleshooting

- **Step count stuck at zero / hotkey doesn't seem to do anything**: almost
  always means another app has claimed that same global hotkey first —
  check for the orange warning banner in the sidebar, try a less common key
  combination in Settings (e.g. `Control+Shift+F9`), or just use
  **📷 Capture Now**.
- A rolling diagnostics log is written to
  `%APPDATA%\sop-studio-app\debug.log` (both in dev and in an installed
  build) — worth attaching if reporting an issue.

## Data & privacy notes

- Projects (screenshots, the background session video, captions, metadata)
  are stored **only on the local machine**, in the folder you choose —
  nothing is uploaded anywhere by default.
- The background recording (`Files/session.webm`, then numbered files for later sessions) uses
  the quality selected in Settings. Screen, window, and in-app browser-page sources are available.
  Recording a region crops the video as well as the screenshots.
- Typing can be added to screenshot captions during a recording. Browser-page password fields
  are excluded. For other apps this option is off by default because the keyboard hook cannot
  detect password fields; enable it only when appropriate for the content being recorded.
- The encrypted OpenAI API key and hotkey preference are stored locally in
  `%APPDATA%\sop-studio-app\sop-config.json`.
- If an OpenAI API key is configured, screenshots you explicitly capture
  are sent to OpenAI's API *only* when you use the AI Caption feature, to
  generate a suggested instruction. No screenshots are sent otherwise. The
  background session video is never sent anywhere.

## Uninstalling

Use **Settings → Apps → SOP Studio → Uninstall**, or run the uninstaller
from the install directory. This removes the application; your saved
project folders are untouched since they live wherever you chose to save
them.

## License

MIT — see `LICENSE`. Free to use, modify, and redistribute internally.
