# SOP Studio — User Guide

A simple, complete walkthrough of everything the app can do. No technical background needed.

**Looking for install steps instead?** See [INSTALL.md](./INSTALL.md).

---

## What is SOP Studio?

SOP Studio turns you clicking through a piece of software into a finished, professional
step-by-step document — a Word file, a PDF, or a self-contained web page — with almost no
manual writing. You click through your task once, the app grabs a screenshot at every click and
highlights exactly where you clicked, and (optionally) an AI writes the instruction sentence for
each step by reading the screenshot. You review, tweak, reorder, and export.

---

## 1. Starting a project

Click **New** in the top-left of the sidebar. You'll be asked to pick a folder — everything for
this project (screenshots, the reference video, the saved project file) lives inside a new
subfolder created there. You only need to do this once per project; after that, **Record** will
reuse whatever project is already open, or create one automatically if none is.

Every new project opens on a **Title Page** — this is the cover page of your final document.
Fill in:

- **Lesson / Demo** — short labels shown at the top of the page
- **Document Title**
- **Objective / Tools / Prerequisites** — the boxed callout on the cover page

You can delete the Title Page like any other step if you don't want a cover page at all.

---

## 2. Recording your steps

Click the red **● Record** button at the bottom of the sidebar.

1. A dialog asks **what to record**: your entire screen, or a specific window (e.g. just your
   browser). If you pick a window, you can also drag out a smaller rectangle on the preview to
   record only part of it (handy for isolating one section of a page).
2. Once you confirm, the main window minimizes and a small floating pill appears — always on
   top, showing a timer and your step count. That pill is your "recording is live" indicator.
3. **Every left-click you make from then on becomes a new step** — a screenshot is captured
   automatically, with an orange highlight box drawn around roughly where you clicked. If you
   selected a specific window earlier, only clicks inside that window count; clicking elsewhere
   on your desktop is ignored.
4. Hover your taskbar icon for the app to get quick **Pause** / **Stop** buttons, or use the
   floating pill directly.
5. Click **Stop** when you're done. The main window comes back automatically with every step
   already in the sidebar, ready to edit.

**Prefer not to click through your whole task live?** You don't have to record at all — click
**Record** is optional. You can also just press your **capture hotkey** (`F8` by default,
changeable in Settings) any time to grab a single screenshot of whatever's on screen right now,
recording session or not.

---

## 3. The step list (sidebar)

Every screenshot, header, note, and code block you've added shows up here in order. Click any
row to open it in the main editor. A few things you can do right from this list:

- **Drag a row to reorder it.** Drop it between two existing rows (a small **+** button appears
  in the gaps too, for inserting a brand-new step at that exact spot without dragging).
- **🕐 Reorder History** (top-right of the sidebar) — shows a running log of every move you've
  made, tagged by the screenshot's permanent number so it stays meaningful even after several
  reorders. This list is saved with your project.
- **Flip a screenshot row** (⤾ icon) to read its full caption without opening it.
- **✕** deletes a step (with a confirmation-free undo available via Ctrl+Z if you change your mind).
- The **+** menu in any gap lets you insert a **Title Page**, **Section Header**, **Sub-Step**
  (a blank image slot you drag/browse a picture into), **Note**, or **Code Block** anywhere.

---

## 4. Editing a screenshot step

Select any screenshot in the sidebar to open it in the main editor. Above the image is the
**caption bar** — the sentence that will appear next to this screenshot in your exported
document. You can:

- Type it yourself, or click **✨ AI Caption** to have GPT-4o read the screenshot and write it
  for you (see below).
- Use **abc Spell Check** to fix typos/grammar without changing the wording.
- Format text with the **B / U / I** buttons, or pick a font/color — this is real rich text, not
  markdown, and shows up exactly as styled in your exported document.

### Annotation tools (below the image)

- **↖ Select** — the default; drag existing boxes to move them, drag a corner handle to resize.
- **✂ Crop** — draw a rectangle to permanently crop the image to that area.
- **⬜ Box** — draw an orange highlight box around whatever you want to call attention to.
  Drawing more than one box on the same screenshot tells the AI these are sequential actions on
  one screen (see below).
- **💧 Blur** — draw a rectangle to permanently redact that area (real pixel blur, baked into
  every export — not something a viewer could strip out later).
- **🔤 OCR** — draw a rectangle around any on-screen text to have it read back to you exactly as
  written (handy for copying an exact label/spelling into your caption). Every result you read
  is also saved to the **📋 OCR Clipboard** button next to the tools, so you can come back to
  anything you've read this session, copy it again, or clear it out.
- **Border** checkbox and **🗑 Delete** live in the same toolbar.

### AI Caption — how it reads your screenshot

The AI is given the *whole* screenshot (not just a tiny crop), so it has enough context to tell
a button from a text field. If you've drawn one highlight box, it decides whether that's
something to **click** or something to **type into**, and writes one instruction sentence
accordingly. If you've drawn two boxes on the same screenshot (say, clicking a search field and
then the text you typed into it), it numbers them and writes one combined sentence — e.g.
*Click "Search" and type "invoice 2024"* — instead of two separate lines, when they look like a
click-then-type pair. Unrelated multi-box actions still get one line each, in order.

**🪄 Regenerate All** (top toolbar) runs AI Caption on every screenshot in the project in one go,
in order — useful after recording a long session with no API key set, once you add one later.

---

## 5. Section Headers, Notes, and Code Blocks

Insert these from any **+** gap in the sidebar.

- **Section Header** — a short title that groups the steps under it (numbered automatically,
  e.g. "Step 2").
- **Note** — a free-form callout box. Click into the page-sized box in the main editor and type;
  real multi-line text, scrolls if it runs long.
- **Code Block** — same idea, styled as a monospace code panel. Both export as a bordered,
  shaded box in your Word document and a boxed block in the PDF, and both correctly paginate if
  they're long enough to spill onto a second page.

---

## 6. Preview (slideshow)

Click **▶ Preview** to watch your screenshots play back like a slideshow — a synthesized cursor
glides from each step's previous click point to the next one, then pulses on arrival, purely
from the coordinates you already captured (no video processing). Useful for a quick sanity check
before exporting. Click **✏️ Edit** while previewing to drag the highlight box or the cursor's
starting point directly on the image if the auto-placement isn't quite right. **💾 Save as HTML**
exports this exact slideshow as one self-contained web page you can send to someone with nothing
installed — it plays in any browser.

---

## 7. Exporting

Click the green **Export** button for a Word document (`.docx`), or the small **▾** next to it
for a **PDF** instead. Both include your Title Page, a numbered table of contents of your section
headers, then every step in order — screenshots with their captions and highlight/blur baked in,
section headers, notes, and code blocks all formatted appropriately. If a file with the same name
already exists, the export is saved alongside it with `(1)`, `(2)`, etc. — nothing gets
overwritten.

---

## 8. Settings (⚙ tab, right edge of the window)

- **Capture Hotkey** — the key that grabs a single screenshot any time (default `F8`). If it
  stops working, another running app has likely claimed the same key first — the sidebar shows
  an orange warning banner when that happens; pick a different key here.
- **Session Recording Quality** — only affects the background reference video saved alongside
  your screenshots, never the screenshots themselves (those always stay full quality).
- **OpenAI API Key** — required for AI Caption / Spell Check / Regenerate All. Everything else
  in the app works fully without one.
- **🌙 / ☀️** toggles day/night mode.
- **Check for Updates** at the bottom of the panel.

---

## 9. Recent Projects (🕓 tab, left edge of the window)

Every project you've saved or opened on this machine shows up here for quick reopening — no need
to hunt through folders. Expand a row (▸) for **Delete** (removes it from this list only, your
files on disk are untouched), **Open Location** (reveals the folder), and a peek at the actual
files saved inside.

---

## 10. Keyboard shortcuts

| Key | Does |
|---|---|
| `Ctrl` / `Cmd` + `K` | Open the command palette — search any action or jump straight to any step by typing part of its caption |
| `?` | Show the shortcuts help |
| `F8` (configurable) | Capture a screenshot |
| `Ctrl/Cmd + Z` | Undo |
| `Ctrl/Cmd + Shift + Z` (or `Ctrl+Y`) | Redo |
| Drag a step in the sidebar | Reorder it |
| `Esc` | Close the open dialog |

---

## Troubleshooting

- **Hotkey/step count doesn't seem to respond** — almost always means another application has
  claimed that exact key combination first. Check for the orange warning banner in the sidebar,
  and pick a less common combination in Settings (e.g. `Control+Shift+F9`).
- **Clicks are being captured outside the window I selected** — make sure you picked "A Specific
  Window" (not the entire screen) in the recording dialog; window-scoping only applies to that
  choice.
- **OCR or AI Caption seems stuck** — both time out on their own after a short wait rather than
  hanging forever; if AI Caption fails, double check your OpenAI API key in Settings.
- **A diagnostics log** is written to `%APPDATA%\sop-studio-app\debug.log` — worth attaching if
  you're reporting an issue.

---

## Privacy notes

- Everything (screenshots, the reference video, captions, project data) is stored **only on
  your machine**, in the folder you chose. Nothing is uploaded anywhere by default.
- If you've added an OpenAI API key, only the exact screenshot you click **AI Caption** /
  **Regenerate All** on is sent to OpenAI, and only to generate that one caption. The background
  reference video is never sent anywhere, and nothing is sent at all if no API key is configured.
