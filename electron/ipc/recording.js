import { BrowserWindow, desktopCapturer, screen, nativeImage } from 'electron'
import path from 'node:path'
import fsp from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import sharp from 'sharp'
// N-API based (napi_versions in its package.json), same as uiohook-napi/sharp -- ABI-stable
// across Node/Electron, no rebuild step needed despite shipping a native binding.
import { activeWindow } from 'active-win'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
// uiohook-napi is CJS with a native .node binary -- createRequire is the ESM-safe way in.
const require = createRequire(import.meta.url)
const { uIOhook, UiohookKey } = require('uiohook-napi')

let overlayWindow = null
let browserPageWindow = null
let videoFileHandle = null
let writeChain = Promise.resolve()
let writeError = null
let clickListenerActive = false
let recordingStarting = false
let finishingPromise = null
let typedBuffer = ''
let typingTimer = null
let typingChain = Promise.resolve()
let typingContext = null
let capsLockOn = false
let recordingGeneration = 0

const LETTER_KEYS = new Map('ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((letter) => [UiohookKey[letter], letter]))
const DIGIT_KEYS = new Map('0123456789'.split('').map((digit) => [UiohookKey[digit], digit]))
const SHIFTED_DIGITS = ')!@#$%^&*('
const PUNCTUATION = new Map([
  [UiohookKey.Semicolon, [';', ':']], [UiohookKey.Equal, ['=', '+']],
  [UiohookKey.Comma, [',', '<']], [UiohookKey.Minus, ['-', '_']],
  [UiohookKey.Period, ['.', '>']], [UiohookKey.Slash, ['/', '?']],
  [UiohookKey.Backquote, ['`', '~']], [UiohookKey.BracketLeft, ['[', '{']],
  [UiohookKey.Backslash, ['\\', '|']], [UiohookKey.BracketRight, [']', '}']],
  [UiohookKey.Quote, ["'", '"']],
])

function printableKey(event) {
  if (event.ctrlKey || event.altKey || event.metaKey) return null
  if (event.keycode === UiohookKey.Space) return ' '
  const letter = LETTER_KEYS.get(event.keycode)
  if (letter) return event.shiftKey !== capsLockOn ? letter : letter.toLowerCase()
  const digit = DIGIT_KEYS.get(event.keycode)
  if (digit) return event.shiftKey ? SHIFTED_DIGITS[Number(digit)] : digit
  const punctuation = PUNCTUATION.get(event.keycode)
  if (punctuation) return punctuation[event.shiftKey ? 1 : 0]
  for (let i = 0; i <= 9; i++) if (event.keycode === UiohookKey[`Numpad${i}`]) return String(i)
  return null
}

function takeTypedText() {
  if (typingTimer) clearTimeout(typingTimer)
  typingTimer = null
  const text = typedBuffer.trim().slice(0, 240)
  typedBuffer = ''
  return text
}

function flushTypedText(mainWindow, logDebug) {
  const text = takeTypedText()
  if (!text || !state.active || state.isPaused || !state.captureTyping) return
  dispatchCapture(mainWindow, logDebug, 'typing', typingContext, { typedText: text })
}

async function handleKeyDown(event, mainWindow, logDebug, generation) {
  if (generation !== recordingGeneration) return
  if (!state.active || state.isPaused || !state.captureTyping || state.sourceType === 'browserPage') return
  if (event.keycode === UiohookKey.CapsLock) { capsLockOn = !capsLockOn; return }
  let focusedWindow = null
  if (state.sourceType === 'window') {
    focusedWindow = await focusedSelectedWindow()
    if (!focusedWindow) return
  } else if (state.sourceType === 'screen' && state.displayId) {
    try {
      focusedWindow = await activeWindow()
      if (!focusedWindow) return
      const center = screen.screenToDipPoint({
        x: Math.round(focusedWindow.bounds.x + focusedWindow.bounds.width / 2),
        y: Math.round(focusedWindow.bounds.y + focusedWindow.bounds.height / 2),
      })
      if (String(screen.getDisplayNearestPoint(center).id) !== String(state.displayId)) return
    } catch { return }
  }
  if (generation !== recordingGeneration || !state.active || state.isPaused) return
  if (event.keycode === UiohookKey.Backspace) typedBuffer = typedBuffer.slice(0, -1)
  else if (event.keycode === UiohookKey.Enter) {
    if (!typedBuffer.trim()) return
    if (typingTimer) clearTimeout(typingTimer)
    typingTimer = setTimeout(() => flushTypedText(mainWindow, logDebug), 300)
    return
  } else {
    const character = printableKey(event)
    if (!character) return
    typedBuffer = (typedBuffer + character).slice(-240)
  }
  const cursor = screen.getCursorScreenPoint()
  typingContext = {
    cursor,
    cursorPx: screen.dipToScreenPoint(cursor),
    windowBounds: focusedWindow?.bounds || null,
  }
  if (typingTimer) clearTimeout(typingTimer)
  typingTimer = setTimeout(() => flushTypedText(mainWindow, logDebug), 1100)
}

export function isOverlaySender(sender) {
  return !!overlayWindow && !overlayWindow.isDestroyed() && sender === overlayWindow.webContents
}

export function isBrowserPageSource(sourceId) {
  return !!browserPageWindow && !browserPageWindow.isDestroyed() &&
    browserPageWindow.getMediaSourceId() === sourceId
}

export function isBrowserPageSender(sender) {
  return !!browserPageWindow && !browserPageWindow.isDestroyed() && sender === browserPageWindow.webContents
}

export function getBrowserPageFrame() {
  return browserPageWindow && !browserPageWindow.isDestroyed()
    ? browserPageWindow.webContents.mainFrame : null
}

export async function openBrowserPage(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.length > 2048) throw new Error('Enter a valid page address.')
  const url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`)
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Only HTTP and HTTPS pages can be recorded.')
  if (!browserPageWindow || browserPageWindow.isDestroyed()) {
    browserPageWindow = new BrowserWindow({
      width: 1280, height: 800, minWidth: 640, minHeight: 480,
      title: 'SOP Studio Browser Page', autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, '..', 'browser-page-preload.cjs'),
        partition: 'persist:sop-browser-page',
        contextIsolation: true, nodeIntegration: false, sandbox: true,
        backgroundThrottling: false,
      },
    })
    browserPageWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    browserPageWindow.webContents.on('will-navigate', (event, nextUrl) => {
      if (!/^https?:\/\//i.test(nextUrl)) event.preventDefault()
    })
    browserPageWindow.on('closed', () => { browserPageWindow = null })
  }
  await browserPageWindow.loadURL(url.href)
  browserPageWindow.show()
  return refreshBrowserPage()
}

export async function refreshBrowserPage() {
  if (!browserPageWindow || browserPageWindow.isDestroyed()) throw new Error('The browser page is closed.')
  const thumbnail = (await browserPageWindow.webContents.capturePage()).resize({ width: 320, height: 200 }).toDataURL()
  const url = new URL(browserPageWindow.webContents.getURL())
  return {
    id: browserPageWindow.getMediaSourceId(),
    name: `Browser page — ${url.hostname}`,
    type: 'browserPage',
    displayId: null,
    thumbnail,
  }
}

export async function captureBrowserPage(screenshotsDir, source, captureContext = {}) {
  if (!isBrowserPageSource(source?.sourceId)) throw new Error('The selected browser page is no longer open.')
  const image = await browserPageWindow.webContents.capturePage()
  const size = image.getSize()
  if (!size.width || !size.height) throw new Error('The browser page could not be captured.')
  const bounds = browserPageWindow.getContentBounds()
  const cursor = captureContext?.cursor && Number.isFinite(captureContext.cursor.x) && Number.isFinite(captureContext.cursor.y)
    ? captureContext.cursor : screen.getCursorScreenPoint()
  let relX = Math.min(1, Math.max(0, (cursor.x - bounds.x) / bounds.width))
  let relY = Math.min(1, Math.max(0, (cursor.y - bounds.y) / bounds.height))
  let png = image.toPNG()
  let width = size.width, height = size.height
  if (source.region) {
    const { x1, y1, x2, y2 } = source.region
    const left = Math.max(0, Math.floor(x1 * width)), top = Math.max(0, Math.floor(y1 * height))
    const right = Math.min(width, Math.ceil(x2 * width)), bottom = Math.min(height, Math.ceil(y2 * height))
    width = Math.max(1, right - left)
    height = Math.max(1, bottom - top)
    png = await sharp(png).extract({ left, top, width, height }).png().toBuffer()
    relX = relX >= x1 && relX <= x2 ? (relX - x1) / (x2 - x1) : 0.5
    relY = relY >= y1 && relY <= y2 ? (relY - y1) / (y2 - y1) : 0.5
  }
  await fsp.mkdir(screenshotsDir, { recursive: true })
  const filePath = path.join(screenshotsDir, `shot_${Date.now()}_${randomUUID()}.png`)
  await fsp.writeFile(filePath, png)
  return { filePath, width, height, relX, relY }
}
const state = {
  active: false,
  projectPath: null,
  videoPath: null,
  startTime: null,
  pausedMs: 0,
  pauseStartedAt: null,
  isPaused: false,
  stepCount: 0,
  // The source the user picked (screen or window) and, optionally, a sub-region of it -- set
  // once at recording start, used to scope every screenshot for the rest of the session.
  sourceId: null,
  sourceType: null,
  sourceName: null, // visible label for the selected window
  displayId: null,
  region: null,
  captureTyping: false,
}

export function getRecordingState() {
  return { ...state }
}

export function getCaptureSource() {
  if (!state.active) return null
  return {
    sourceId: state.sourceId, type: state.sourceType,
    displayId: state.displayId, region: state.region,
  }
}

// Screens + windows, with thumbnails, for the "what should I record" picker. Chromium/Electron
// only exposes whole OS windows to desktop capture, not individual browser tabs -- there's no
// API a regular desktop app can call to enumerate or target a single tab, so a Chrome window
// (with just the relevant tab open, or narrowed with a custom region below) is as close as this
// gets.
export async function listSources() {
  const sources = await desktopCapturer.getSources({
    types: ['screen', 'window'],
    thumbnailSize: { width: 320, height: 200 },
  })
  return sources.filter((s) => !isBrowserPageSource(s.id)).map((s) => ({
    id: s.id,
    name: s.name,
    type: s.id.startsWith('screen') ? 'screen' : 'window',
    thumbnail: s.thumbnail.toDataURL(),
    displayId: s.display_id || null,
  }))
}

// Windows taskbar thumbnail toolbar (hover the app's taskbar icon while recording -- Pause and
// Stop sit right there, no need to find and click back into the floating overlay window).
// Icons are rasterized once from inline SVG via sharp (already a dependency) since
// setThumbarButtons needs a real nativeImage, not text/emoji.
let thumbarIcons = null
async function getThumbarIcons() {
  if (thumbarIcons) return thumbarIcons
  const render = async (svgInner) => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">${svgInner}</svg>`
    const buf = await sharp(Buffer.from(svg)).png().toBuffer()
    return nativeImage.createFromBuffer(buf)
  }
  thumbarIcons = {
    pause: await render('<rect x="9" y="7" width="5" height="18" rx="1.5" fill="#fff"/><rect x="18" y="7" width="5" height="18" rx="1.5" fill="#fff"/>'),
    resume: await render('<path d="M10 6 L26 16 L10 26 Z" fill="#fff"/>'),
    stop: await render('<rect x="8" y="8" width="16" height="16" rx="2" fill="#fff"/>'),
  }
  return thumbarIcons
}

async function updateThumbar(mainWindow) {
  if (process.platform !== 'win32' || !mainWindow || mainWindow.isDestroyed()) return
  const icons = await getThumbarIcons()
  mainWindow.setThumbarButtons([
    {
      tooltip: state.isPaused ? 'Resume Recording' : 'Pause Recording',
      icon: state.isPaused ? icons.resume : icons.pause,
      click: () => togglePause(mainWindow),
    },
    {
      tooltip: 'Stop Recording',
      icon: icons.stop,
      click: () => requestStop(mainWindow),
    },
  ])
}

function clearThumbar(mainWindow) {
  if (process.platform !== 'win32' || !mainWindow || mainWindow.isDestroyed()) return
  mainWindow.setThumbarButtons([])
}

export async function getScreenSourceId() {
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } })
  const cursor = screen.getCursorScreenPoint()
  const display = screen.getDisplayNearestPoint(cursor)
  const source = sources.find((s) => s.display_id && String(display.id) === s.display_id) || sources[0]
  if (!source) throw new Error('No screen source available to record.')
  // True pixel size (DIP bounds * scaleFactor), same trick as capture.js -- the renderer needs
  // this to size "High"/"Ultra" recording quality at native resolution instead of a guessed cap.
  return {
    sourceId: source.id,
    nativeWidth: Math.round(display.bounds.width * display.scaleFactor),
    nativeHeight: Math.round(display.bounds.height * display.scaleFactor),
  }
}

function createOverlayWindow(isDev, devServerUrl) {
  overlayWindow = new BrowserWindow({
    width: 320,
    height: 76,
    x: 60,
    y: 60,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    resizable: false,
    skipTaskbar: true,
    hasShadow: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'overlay-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  const overlayUrl = pathToFileURL(path.join(__dirname, '..', '..', 'dist', 'overlay.html')).href
  overlayWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  overlayWindow.webContents.on('will-navigate', (event, url) => {
    if (isDev ? url !== `${devServerUrl}/overlay.html` : url !== overlayUrl) event.preventDefault()
  })
  overlayWindow.setAlwaysOnTop(true, 'screen-saver')
  // Exclude the overlay from ALL screen capture (WDA_EXCLUDEFROMCAPTURE): the user sees the
  // timer/step pill, but screenshots and the background session video never contain it.
  overlayWindow.setContentProtection(true)
  if (isDev) overlayWindow.loadURL(`${devServerUrl}/overlay.html`)
  else overlayWindow.loadFile(path.join(__dirname, '..', '..', 'dist', 'overlay.html'))
  overlayWindow.on('closed', () => { overlayWindow = null })
  return overlayWindow
}

// Electron's window source ID contains the native Windows handle. Match that handle against
// the focused window, so browser-tab title changes and duplicate window titles cannot redirect
// click-triggered captures to a different app.
async function focusedSelectedWindow() {
  if (state.sourceType !== 'window' && state.sourceType !== 'browserPage') return null
  const sourceHandle = /^window:(\d+):\d+$/.exec(state.sourceId || '')?.[1]
  if (!sourceHandle) return null
  try {
    const win = await activeWindow()
    return win && String(win.id) === sourceHandle ? win : null
  } catch {
    // If focus cannot be verified, do not capture another application's window by mistake.
    return null
  }
}

export async function manualCapturePayload() {
  if (state.active && state.isPaused) return null
  const selectedWindow = state.active && (state.sourceType === 'window' || state.sourceType === 'browserPage')
    ? await focusedSelectedWindow() : null
  if (state.active && (state.sourceType === 'window' || state.sourceType === 'browserPage') && !selectedWindow) return null
  await typingChain
  const cursor = screen.getCursorScreenPoint()
  const typedText = state.active && state.captureTyping && state.sourceType !== 'browserPage' ? takeTypedText() : ''
  return {
    triggeredAt: Date.now(),
    captureContext: { cursor, cursorPx: screen.dipToScreenPoint(cursor), windowBounds: selectedWindow?.bounds || null },
    ...(typedText ? { typedText } : {}),
  }
}

// Plain, single debounce -- collapses a double-click/drag-release into one step. Claim only
// after verifying the selected window, so an unrelated click does not suppress a valid one.
const CAPTURE_COOLDOWN_MS = 700
let lastCaptureAt = 0

function claimCapture() {
  const now = Date.now()
  if (now - lastCaptureAt < CAPTURE_COOLDOWN_MS) return false
  lastCaptureAt = now
  return true
}

function dispatchCapture(mainWindow, logDebug, label, captureContext, extra = {}) {
  logDebug?.(`${label} captured`)
  const generation = recordingGeneration
  // Small delay so menus/ripples triggered by the click have painted before we grab.
  setTimeout(() => {
    if (!state.active || state.isPaused || generation !== recordingGeneration) return
    try {
      mainWindow?.webContents.send('capture:hotkey', { triggeredAt: Date.now(), fromClick: true, captureContext, ...extra })
    } catch (e) {
      logDebug?.(`dispatchCapture send failed: ${e.message}`)
    }
  }, 250)
}

export function onBrowserPageTyped(payload, mainWindow, logDebug) {
  if (!state.active || state.isPaused || !state.captureTyping || state.sourceType !== 'browserPage') return
  const text = typeof payload?.text === 'string' ? payload.text.trim().slice(0, 240) : ''
  if (!text) return
  let highlightBox = payload?.box
  if (!highlightBox || ![highlightBox.x1, highlightBox.y1, highlightBox.x2, highlightBox.y2].every(Number.isFinite)) highlightBox = null
  if (highlightBox && state.region) {
    const r = state.region
    const x1 = Math.max(r.x1, highlightBox.x1), y1 = Math.max(r.y1, highlightBox.y1)
    const x2 = Math.min(r.x2, highlightBox.x2), y2 = Math.min(r.y2, highlightBox.y2)
    if (x2 <= x1 || y2 <= y1) return
    highlightBox = {
      x1: (x1 - r.x1) / (r.x2 - r.x1), y1: (y1 - r.y1) / (r.y2 - r.y1),
      x2: (x2 - r.x1) / (r.x2 - r.x1), y2: (y2 - r.y1) / (r.y2 - r.y1),
    }
  }
  dispatchCapture(mainWindow, logDebug, 'browser page typing', null, { typedText: text, highlightBox })
}

export async function drainPendingTyping() {
  if (!state.active || state.isPaused || !state.captureTyping) return null
  if (state.sourceType === 'browserPage') {
    browserPageWindow?.webContents.send('browserPage:flushTyping')
    return null
  }
  await typingChain
  const typedText = takeTypedText()
  return typedText ? { typedText, captureContext: typingContext } : null
}

// Global mouse-click listener: every left-click anywhere on screen (outside our own overlay,
// and -- when a specific window was selected -- outside that window) becomes a capture request,
// mirroring the original Python app's pynput flow. The renderer does the actual screenshot so
// the whole existing capture path is reused.
async function handleMouseDown(e, mainWindow, logDebug) {
  if (e.button !== 1) return // left button only
  if (!state.active || state.isPaused) return
  const pointer = screen.screenToDipPoint({ x: e.x, y: e.y })

  // Ignore clicks on our own floating overlay (pause/stop buttons must not become steps).
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    const b = overlayWindow.getBounds()
    // uiohook gives physical pixels, while Electron window and display bounds use DIPs.
    // Convert the point rather than multiplying bounds, which fails across mixed DPI screens.
    if (pointer.x >= b.x && pointer.x <= b.x + b.width && pointer.y >= b.y && pointer.y <= b.y + b.height) return
  }

  // A custom region only has known absolute screen bounds when it's carved out of a whole
  // display -- region filtering is scoped to the screen+region case; the window case is handled
  // by isWithinSelectedWindow() below instead.
  if (state.region && state.sourceType === 'screen' && state.displayId) {
    const display = screen.getAllDisplays().find((d) => String(d.id) === String(state.displayId))
    if (display) {
      const { x1, y1, x2, y2 } = state.region
      const rx1 = display.bounds.x + x1 * display.bounds.width
      const ry1 = display.bounds.y + y1 * display.bounds.height
      const rx2 = display.bounds.x + x2 * display.bounds.width
      const ry2 = display.bounds.y + y2 * display.bounds.height
      if (pointer.x < rx1 || pointer.x > rx2 || pointer.y < ry1 || pointer.y > ry2) return
    }
  }

  const selectedWindow = await focusedSelectedWindow()
  if ((state.sourceType === 'window' || state.sourceType === 'browserPage') && !selectedWindow) return
  if (!claimCapture()) return
  await typingChain
  const typedText = state.sourceType === 'browserPage' ? '' : takeTypedText()
  dispatchCapture(mainWindow, logDebug, `click at ${e.x},${e.y}`, {
    cursor: pointer,
    cursorPx: { x: e.x, y: e.y },
    windowBounds: selectedWindow?.bounds || null,
  }, typedText ? { typedText } : {})
}

function startClickListener(mainWindow, logDebug) {
  if (clickListenerActive) return
  uIOhook.on('mousedown', (e) => {
    handleMouseDown(e, mainWindow, logDebug).catch((error) => logDebug?.(`mouse capture failed: ${error.message || error}`))
  })
  uIOhook.on('keydown', (e) => {
    const generation = recordingGeneration
    typingChain = typingChain.then(() => handleKeyDown(e, mainWindow, logDebug, generation)).catch((err) => {
      logDebug?.(`typing capture failed: ${err.message || err}`)
    })
  })
  uIOhook.start()
  clickListenerActive = true
}

function stopClickListener() {
  if (!clickListenerActive) return
  try { uIOhook.stop() } catch {}
  uIOhook.removeAllListeners('mousedown')
  uIOhook.removeAllListeners('keydown')
  takeTypedText()
  typingContext = null
  recordingGeneration += 1
  clickListenerActive = false
}

export async function startRecording(args) {
  if (state.active || recordingStarting) throw new Error('A recording is already active.')
  recordingStarting = true
  try { return await startRecordingImpl(args) }
  finally { recordingStarting = false }
}

async function startRecordingImpl({ projectPath, isDev, devServerUrl, mainWindow, logDebug, source }) {
  if (source && !['screen', 'window', 'browserPage'].includes(source.type)) throw new Error('Choose a valid recording source.')
  if (source?.region) {
    const r = source.region
    if (![r.x1, r.y1, r.x2, r.y2].every(Number.isFinite) || r.x1 < 0 || r.y1 < 0 || r.x2 > 1 || r.y2 > 1 || r.x2 - r.x1 < 0.02 || r.y2 - r.y1 < 0.02) {
      throw new Error('Choose a valid recording region.')
    }
  }
  if (source?.sourceId && source.type !== 'browserPage') {
    const types = [source.type]
    const available = await desktopCapturer.getSources({ types, thumbnailSize: { width: 0, height: 0 } })
    if (!available.some((item) => item.id === source.sourceId)) throw new Error('The selected window or screen is no longer available.')
  }
  recordingGeneration += 1
  typingChain = Promise.resolve()
  lastCaptureAt = 0 // every new session starts with a guaranteed-clean debounce
  takeTypedText()
  typingContext = null
  const videoDir = path.join(projectPath, 'Files')
  await fsp.mkdir(videoDir, { recursive: true })
  let videoPath
  for (let index = 1; ; index++) {
    videoPath = path.join(videoDir, index === 1 ? 'session.webm' : `session (${index}).webm`)
    try { videoFileHandle = await fsp.open(videoPath, 'wx'); break }
    catch (error) { if (error.code !== 'EEXIST') throw error }
  }
  writeChain = Promise.resolve()
  writeError = null

  Object.assign(state, {
    active: true, projectPath, videoPath, startTime: Date.now(),
    pausedMs: 0, pauseStartedAt: null, isPaused: false, stepCount: 0,
    sourceId: source?.sourceId || null,
    sourceType: source?.type || null,
    sourceName: source?.name || null,
    displayId: source?.displayId || null,
    region: source?.region || null,
    captureTyping: !!source?.captureTyping,
  })

  try {
    createOverlayWindow(isDev, devServerUrl)
    mainWindow?.minimize()
    startClickListener(mainWindow, logDebug)
    updateThumbar(mainWindow)
  } catch (err) {
    await finishRecording(mainWindow)
    throw err
  }

  // No explicit picker choice (shouldn't happen through the new UI, kept as a safety fallback):
  // auto-pick the display under the cursor, same as before this feature existed.
  if (!source?.sourceId) return getScreenSourceId()

  let nativeWidth = 1920
  let nativeHeight = 1080
  if (source.type === 'screen' && source.displayId) {
    const display = screen.getAllDisplays().find((d) => String(d.id) === String(source.displayId))
    if (display) {
      nativeWidth = Math.round(display.bounds.width * display.scaleFactor)
      nativeHeight = Math.round(display.bounds.height * display.scaleFactor)
    }
  }
  // Windows can't be sized this way ahead of time -- getUserMedia clamps to the window's actual
  // pixel size regardless of what we ask for, so this is just a generous upper bound for the
  // recording-quality preset math in the renderer.
  return { sourceId: source.sourceId, nativeWidth, nativeHeight }
}

export function appendVideoChunk(buffer) {
  const handle = videoFileHandle
  if (!handle) return Promise.resolve()
  const pending = writeChain.then(async () => {
    if (writeError) throw writeError
    let offset = 0
    while (offset < buffer.length) {
      const { bytesWritten } = await handle.write(buffer, offset, buffer.length - offset)
      if (!bytesWritten) throw new Error('The recording file stopped accepting data.')
      offset += bytesWritten
    }
  })
  writeChain = pending.catch((err) => { writeError = err })
  return pending
}

export function notifyStep(count) {
  state.stepCount = count
  overlayWindow?.webContents.send('overlay:update', { stepCount: count })
}

export function togglePause(mainWindow) {
  if (!state.active) return
  state.isPaused = !state.isPaused
  if (state.isPaused) takeTypedText()
  if (state.isPaused) state.pauseStartedAt = Date.now()
  else if (state.pauseStartedAt) { state.pausedMs += Date.now() - state.pauseStartedAt; state.pauseStartedAt = null }
  overlayWindow?.webContents.send('overlay:update', { isPaused: state.isPaused })
  mainWindow?.webContents.send('recording:pause-toggled', state.isPaused)
  updateThumbar(mainWindow) // swap the taskbar icon between Pause <-> Resume to match
}

export function requestStop(mainWindow) {
  if (!state.active) return
  mainWindow?.webContents.send('recording:stop-requested')
}

export function finishRecording(mainWindow) {
  if (finishingPromise) return finishingPromise
  const finish = finishRecordingImpl(mainWindow)
  finishingPromise = finish
  finish.finally(() => { if (finishingPromise === finish) finishingPromise = null }).catch(() => {})
  return finish
}

async function finishRecordingImpl(mainWindow) {
  stopClickListener()
  clearThumbar(mainWindow)
  const handle = videoFileHandle
  videoFileHandle = null
  await writeChain
  let closeError = null
  if (handle) {
    try { await handle.close() } catch (err) { closeError = err }
  }
  state.active = false
  state.sourceId = null
  state.sourceType = null
  state.sourceName = null
  state.displayId = null
  state.region = null
  state.captureTyping = false
  if (overlayWindow && !overlayWindow.isDestroyed()) overlayWindow.close()
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  }
  if (writeError) throw writeError
  if (closeError) throw closeError
}
