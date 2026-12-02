import { app, BrowserWindow, ipcMain, dialog, globalShortcut, shell, session } from 'electron'
import path from 'node:path'
import fs from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'
import store, { getConfig, setConfig, touchRecentProject, removeRecentProject } from './config.js'
import { captureScreenshot } from './ipc/capture.js'
import { createProject, saveProject, loadProject } from './ipc/project.js'
import { exportDocx } from './ipc/docx-export.js'
import { exportHtml } from './ipc/html-export.js'
import { exportPdf } from './ipc/pdf-export.js'
import { generateCaption, processText } from './ipc/ai.js'
import { recognizeRegion } from './ipc/ocr.js'
import * as recording from './ipc/recording.js'
import * as updater from './updater.js'
import sharp from 'sharp'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const isDev = !app.isPackaged
const DEV_SERVER_URL = 'http://localhost:5173'
// Lives in the per-user AppData folder so it's writable and inspectable in both dev and a
// packaged install (Program Files / per-user install dirs are often not writable) -- this
// doubles as a real field-diagnostics log, not just a dev aid.
const DEBUG_LOG_PATH = path.join(app.getPath('userData'), 'debug.log')
// Every write (including the initial truncate) is chained onto this promise so the
// session-start banner can never race with -- and wipe out -- an early log line from
// something like registerHotkey(), which used to fire before the truncating write landed.
let logChain = fs.mkdir(app.getPath('userData'), { recursive: true })
  .then(() => fs.writeFile(DEBUG_LOG_PATH, `--- session start ${new Date().toISOString()} (packaged=${app.isPackaged}) ---\n`))
  .catch(() => {})

function logDebug(msg) {
  logChain = logChain.then(() => fs.appendFile(DEBUG_LOG_PATH, `${new Date().toISOString()} ${msg}\n`)).catch(() => {})
}

let mainWindow = null
let selectedRootDir = null
let selectedManifestPath = null
let activeProjectPath = null
const approvedImageImports = new Set()
const approvedExportPaths = new Set()
const approvedOpenPaths = new Set()
let captureQueue = Promise.resolve()
let pendingCaptures = 0

function samePath(a, b) {
  return typeof a === 'string' && typeof b === 'string' &&
    path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()
}

function withinPath(parent, candidate) {
  if (typeof candidate !== 'string' || !parent) return false
  // Windows paths are case-insensitive, but path.relative() compares them as literal strings --
  // without lowercasing first, a path that differs only in casing from fs.realpath()'s actual
  // on-disk casing (very common: OneDrive-redirected folders, drive-letter casing, etc.) looks
  // like it escaped the project folder and gets rejected, which silently broke crop/OCR/every
  // other action gated by requireScreenshot() on affected machines.
  const relative = path.relative(parent.toLowerCase(), candidate.toLowerCase())
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

function requireActiveProject(projectPath) {
  if (!samePath(activeProjectPath, projectPath)) throw new Error('Select this project in SOP Studio first.')
}

function screenshotsDir() {
  if (!activeProjectPath) throw new Error('Open a project first.')
  return path.join(activeProjectPath, 'Files', 'Screenshots')
}

async function requireScreenshot(pathToCheck) {
  const dir = screenshotsDir()
  if (!withinPath(dir, pathToCheck) || path.extname(pathToCheck).toLowerCase() !== '.png') {
    throw new Error('Image is outside the active project.')
  }
  const [realDir, realImage] = await Promise.all([fs.realpath(dir), fs.realpath(pathToCheck)])
  if (!withinPath(realDir, realImage)) throw new Error('Image is outside the active project.')
}

async function requireScreenshotsDir(dir) {
  if (!samePath(screenshotsDir(), dir)) throw new Error('Invalid screenshot destination.')
  const [realProject, realDir] = await Promise.all([fs.realpath(activeProjectPath), fs.realpath(dir)])
  if (!withinPath(realProject, realDir)) throw new Error('Invalid screenshot destination.')
}

function requireExportPath(outPath, extension) {
  if (typeof outPath !== 'string' || path.extname(outPath).toLowerCase() !== extension ||
      (!samePath(path.dirname(outPath), activeProjectPath) && !approvedExportPaths.has(path.resolve(outPath)))) {
    throw new Error('Choose an export destination first.')
  }
}

async function requireExportImages(data) {
  if (!Array.isArray(data?.steps)) throw new Error('Invalid project steps.')
  for (const step of data.steps) {
    if (step.type === 'image' && step.imgPath) await requireScreenshot(step.imgPath)
  }
}

function handleMain(channel, handler, { allowOverlay = false } = {}) {
  ipcMain.handle(channel, (event, ...args) => {
    const fromMain = mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents
    const fromOverlay = allowOverlay && recording.isOverlaySender(event.sender)
    if ((!fromMain && !fromOverlay) || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('Unauthorized app request.')
    }
    return handler(event, ...args)
  })
}

function createWindow() {
  const bounds = store.get('windowBounds')
  mainWindow = new BrowserWindow({
    width: bounds?.width || 1440,
    height: bounds?.height || 900,
    minWidth: 1024,
    minHeight: 640,
    backgroundColor: '#0f1115',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
    show: false,
  })

  const appUrl = pathToFileURL(path.join(__dirname, '..', 'dist', 'index.html')).href
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  mainWindow.webContents.on('will-attach-webview', (event) => event.preventDefault())
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (isDev ? !url.startsWith(`${DEV_SERVER_URL}/`) : url !== appUrl) event.preventDefault()
  })

  mainWindow.once('ready-to-show', () => mainWindow.show())

  if (bounds?.isMaximized) mainWindow.maximize()

  const persistBounds = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    store.set('windowBounds', { ...mainWindow.getBounds(), isMaximized: mainWindow.isMaximized() })
  }
  mainWindow.on('resize', persistBounds)
  mainWindow.on('move', persistBounds)
  mainWindow.on('close', persistBounds)

  if (isDev) {
    mainWindow.loadURL(DEV_SERVER_URL)
    mainWindow.webContents.openDevTools({ mode: 'detach' })
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'))
  }
}

let lastHotkeyRegisterOk = true

function registerHotkey(accelerator) {
  globalShortcut.unregisterAll()
  try {
    const ok = globalShortcut.register(accelerator, async () => {
      try {
        logDebug(`hotkey fired: ${accelerator}`)
        const payload = await recording.manualCapturePayload()
        if (payload) mainWindow?.webContents.send('capture:hotkey', payload)
      } catch (error) {
        logDebug(`hotkey capture failed: ${error.message || error}`)
      }
    })
    lastHotkeyRegisterOk = ok
    logDebug(`registerHotkey(${accelerator}) -> ${ok ? 'OK' : 'FAILED (invalid accelerator, or already claimed by another app)'}`)
    mainWindow?.webContents.send('hotkey:registered', { accelerator, ok })
  } catch (e) {
    lastHotkeyRegisterOk = false
    logDebug(`registerHotkey(${accelerator}) threw: ${e.message}`)
    mainWindow?.webContents.send('hotkey:registered', { accelerator, ok: false })
  }
}

// Single-instance: a second launch focuses the existing window instead of spawning a
// duplicate app (two instances would also fight over the global hotkey and click hook).
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.show()
      mainWindow.focus()
    }
  })

  app.whenReady().then(() => {
    createWindow()
    session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
      const pageFrame = recording.getBrowserPageFrame()
      const fromMain = mainWindow && !mainWindow.isDestroyed() && request.frame === mainWindow.webContents.mainFrame
      callback(fromMain && pageFrame ? { video: pageFrame } : null)
    })
    registerHotkey(store.get('hotkey') || 'F8')
    updater.initAutoUpdater(mainWindow, logDebug)
    // checkForUpdates() no-ops (logs, doesn't alert) if there's no publish feed reachable --
    // see updater.js. Only makes sense against a real packaged build, not `npm run dev`.
    if (app.isPackaged) updater.checkForUpdates()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })
}

app.on('will-quit', () => globalShortcut.unregisterAll())
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

// --- IPC: config ---
function publicConfig() {
  const { openaiKey, hotkey, recordingQuality, theme } = getConfig()
  return { hasOpenAIKey: !!openaiKey, hotkey, recordingQuality, theme }
}
handleMain('config:get', () => publicConfig())
handleMain('config:set', (_e, partial) => {
  if (!partial || typeof partial !== 'object' || Array.isArray(partial)) throw new Error('Invalid settings.')
  for (const [key, value] of Object.entries(partial)) {
    if (!['openaiKey', 'hotkey', 'recordingQuality', 'theme'].includes(key) || typeof value !== 'string' || value.length > 512) {
      throw new Error('Invalid settings.')
    }
  }
  setConfig(partial)
  return publicConfig()
})
handleMain('util:getAppVersion', () => app.getVersion())

// --- IPC: auto-update ---
handleMain('update:check', () => updater.checkForUpdates())
handleMain('update:download', () => updater.downloadUpdate())
handleMain('update:install', () => updater.quitAndInstall())

// --- IPC: dialogs ---
handleMain('dialog:pickDirectory', async () => {
  const res = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory'] })
  selectedRootDir = res.canceled ? null : res.filePaths[0]
  return selectedRootDir
})
handleMain('dialog:pickProjectFile', async () => {
  // .sop is the current save format; .json stays accepted so projects saved before this
  // change still open with no migration step.
  const res = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    filters: [{ name: 'SOP Project', extensions: ['sop', 'json'] }],
  })
  selectedManifestPath = res.canceled ? null : res.filePaths[0]
  return selectedManifestPath
})
handleMain('dialog:pickSaveDocx', async (_e, defaultName) => {
  const res = await dialog.showSaveDialog(mainWindow, {
    defaultPath: defaultName,
    filters: [{ name: 'Word Document', extensions: ['docx'] }],
  })
  if (!res.canceled && res.filePath) approvedExportPaths.add(path.resolve(res.filePath))
  return res.canceled ? null : res.filePath
})
handleMain('dialog:pickSaveHtml', async (_e, defaultName) => {
  const res = await dialog.showSaveDialog(mainWindow, {
    defaultPath: defaultName,
    filters: [{ name: 'HTML Page', extensions: ['html'] }],
  })
  if (!res.canceled && res.filePath) approvedExportPaths.add(path.resolve(res.filePath))
  return res.canceled ? null : res.filePath
})
handleMain('dialog:pickSavePdf', async (_e, defaultName) => {
  const res = await dialog.showSaveDialog(mainWindow, {
    defaultPath: defaultName,
    filters: [{ name: 'PDF Document', extensions: ['pdf'] }],
  })
  if (!res.canceled && res.filePath) approvedExportPaths.add(path.resolve(res.filePath))
  return res.canceled ? null : res.filePath
})

// --- IPC: project persistence ---
function projectDisplayName(meta) {
  return `${meta?.less || ''} ${meta?.demo || ''}`.trim() + (meta?.title ? ` — ${meta.title}` : '') || 'Untitled Project'
}
handleMain('project:create', async (_e, rootDir, meta) => {
  if (!samePath(selectedRootDir, rootDir)) throw new Error('Choose a project folder first.')
  const result = await createProject(rootDir, meta)
  activeProjectPath = result.projectPath
  selectedRootDir = null
  return result
})
handleMain('project:save', async (_e, projectPath, data) => {
  requireActiveProject(projectPath)
  const manifestPath = await saveProject(projectPath, data)
  touchRecentProject({ projectPath, manifestPath, name: projectDisplayName(data.meta) })
  return manifestPath
})
handleMain('project:load', async (_e, manifestPath) => {
  const recent = getConfig().recentProjects || []
  const fromRecent = typeof manifestPath === 'string' && /\.(sop|json)$/i.test(manifestPath) &&
    recent.some((p) => samePath(p.projectPath, path.dirname(manifestPath)))
  if (!samePath(selectedManifestPath, manifestPath) && !fromRecent) {
    throw new Error('Choose a project file first.')
  }
  const result = await loadProject(manifestPath)
  activeProjectPath = result.projectPath
  selectedManifestPath = null
  touchRecentProject({ projectPath: result.projectPath, manifestPath, name: projectDisplayName(result.meta) })
  return result
})
handleMain('project:getRecents', () => getConfig().recentProjects || [])
handleMain('project:removeRecent', (_e, projectPath) => removeRecentProject(projectPath))
// Recent Projects panel's "expand" -- just the project's own manifest/exports, not the
// Files/Screenshots subfolder, so it's a short useful list rather than a dump of every asset.
handleMain('project:listFiles', async (_e, projectPath) => {
  const recent = getConfig().recentProjects || []
  if (!samePath(activeProjectPath, projectPath) && !recent.some((p) => samePath(p.projectPath, projectPath))) return []
  try {
    const entries = await fs.readdir(projectPath, { withFileTypes: true })
    return entries
      .filter((e) => e.isFile() && /\.(sop|json|docx|pdf|html)$/i.test(e.name))
      .map((e) => e.name)
      .sort()
  } catch {
    return []
  }
})

// --- IPC: capture ---
handleMain('capture:now', async (_e, dir, source, captureContext) => {
  await requireScreenshotsDir(dir)
  const selectedSource = recording.getCaptureSource() || source
  if (pendingCaptures >= 3) throw new Error('Screenshot capture is busy. Try again in a moment.')
  pendingCaptures += 1
  const capture = captureQueue.then(async () => {
    await requireScreenshotsDir(dir)
    return selectedSource?.type === 'browserPage'
      ? recording.captureBrowserPage(dir, selectedSource, captureContext)
      : captureScreenshot(dir, selectedSource, captureContext)
  })
  captureQueue = capture.catch(() => {}).finally(() => { pendingCaptures -= 1 })
  return capture
})
handleMain('capture:setHotkey', (_e, accelerator) => {
  setConfig({ hotkey: accelerator })
  registerHotkey(accelerator)
  return true
})

// --- IPC: AI ---
handleMain('ai:caption', async (_e, imgPath, annotations, prevCaption) => {
  await requireScreenshot(imgPath)
  return generateCaption(imgPath, annotations, prevCaption)
})
handleMain('ai:processText', (_e, text, mode) => processText(text, mode))
handleMain('ocr:recognize', async (_e, imgPath, box) => {
  await requireScreenshot(imgPath)
  return recognizeRegion(imgPath, box)
})

// --- IPC: export ---
handleMain('export:docx', async (_e, outPath, data) => {
  requireExportPath(outPath, '.docx')
  await requireExportImages(data)
  const finalPath = await exportDocx(outPath, data)
  approvedOpenPaths.add(path.resolve(finalPath))
  return finalPath
})
handleMain('export:html', async (_e, outPath, data) => {
  requireExportPath(outPath, '.html')
  await requireExportImages(data)
  const finalPath = await exportHtml(outPath, data)
  approvedOpenPaths.add(path.resolve(finalPath))
  return finalPath
})
handleMain('export:pdf', async (_e, outPath, data) => {
  requireExportPath(outPath, '.pdf')
  await requireExportImages(data)
  const finalPath = await exportPdf(outPath, data)
  approvedOpenPaths.add(path.resolve(finalPath))
  return finalPath
})

// --- IPC: recording (video capture + floating overlay) ---
handleMain('recording:start', (_e, projectPath, source) => {
  requireActiveProject(projectPath)
  if (source?.type === 'browserPage' && !recording.isBrowserPageSource(source.sourceId)) {
    throw new Error('Open the browser page again before recording.')
  }
  return recording.startRecording({ projectPath, isDev, devServerUrl: DEV_SERVER_URL, mainWindow, logDebug, source })
})
handleMain('recording:listSources', () => recording.listSources())
handleMain('recording:openBrowserPage', (_e, url) => recording.openBrowserPage(url))
handleMain('recording:refreshBrowserPage', () => recording.refreshBrowserPage())
ipcMain.on('browserPage:typed', (event, payload) => {
  if (!recording.isBrowserPageSender(event.sender) || event.senderFrame !== event.sender.mainFrame) return
  recording.onBrowserPageTyped(payload, mainWindow, logDebug)
})
handleMain('recording:getState', () => recording.getRecordingState(), { allowOverlay: true })
handleMain('recording:drainPendingTyping', () => recording.drainPendingTyping())
handleMain('recording:appendVideoChunk', (_e, buffer) => {
  if (!(buffer instanceof ArrayBuffer || ArrayBuffer.isView(buffer)) ||
      buffer.byteLength > 16 * 1024 * 1024) throw new Error('Invalid video chunk.')
  return recording.appendVideoChunk(Buffer.from(buffer))
})
handleMain('recording:notifyStep', (_e, count) => recording.notifyStep(count))
handleMain('recording:finish', () => recording.finishRecording(mainWindow))
// The overlay window has no access to the main renderer's MediaRecorder instance, so its
// buttons just ask main to relay the request -- the main renderer does the actual pause/stop.
handleMain('overlay:togglePause', () => recording.togglePause(mainWindow), { allowOverlay: true })
handleMain('overlay:stop', () => recording.requestStop(mainWindow), { allowOverlay: true })

// --- IPC: misc ---
// Chromium blocks cross-origin file:// fetches from an http://localhost page (dev server),
// which would silently break every screenshot preview in dev mode -- reading the bytes over
// IPC and handing back a data URL sidesteps that entirely, identically in dev and packaged.
handleMain('util:readImageDataUrl', async (_e, p) => {
  await requireScreenshot(p)
  if ((await fs.stat(p)).size > 40 * 1024 * 1024) throw new Error('Image is too large to display.')
  const buffer = await fs.readFile(p)
  return `data:image/png;base64,${buffer.toString('base64')}`
})
handleMain('util:readImageThumbnailDataUrl', async (_e, p) => {
  await requireScreenshot(p)
  if ((await fs.stat(p)).size > 40 * 1024 * 1024) throw new Error('Image is too large to display.')
  const buffer = await sharp(p).resize(128, 88, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 65 }).toBuffer()
  return `data:image/jpeg;base64,${buffer.toString('base64')}`
})
handleMain('util:debugLog', (_e, msg) => logDebug(String(msg).slice(0, 1000)))
handleMain('util:getHotkeyStatus', () => ({ accelerator: store.get('hotkey') || 'F8', ok: lastHotkeyRegisterOk }))
handleMain('util:openPath', (_e, p) => {
  const recent = getConfig().recentProjects || []
  const projectFolders = [activeProjectPath, ...recent.map((entry) => entry.projectPath)].filter(Boolean)
  const projectDocument = typeof p === 'string' && /\.(docx|pdf|html)$/i.test(p) &&
    projectFolders.some((folder) => samePath(folder, path.dirname(p)))
  if (!samePath(activeProjectPath, p) && !recent.some((entry) => samePath(entry.projectPath, p)) &&
      !projectDocument && !approvedOpenPaths.has(path.resolve(p))) throw new Error('This file was not opened or exported by SOP Studio.')
  return shell.openPath(p)
})
handleMain('dialog:pickImage', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'] }],
  })
  if (!res.canceled && res.filePaths[0]) approvedImageImports.add(path.resolve(res.filePaths[0]))
  return res.canceled ? null : res.filePaths[0]
})
handleMain('project:approveDroppedImage', (_e, p) => {
  if (typeof p !== 'string' || !/\.(png|jpe?g|webp|bmp|gif)$/i.test(p)) return null
  approvedImageImports.add(path.resolve(p))
  return p
})
// Copy a user-chosen image into the project's Screenshots folder (converted to PNG so the
// rest of the pipeline -- annotations, export -- only ever deals with one format).
handleMain('project:importImage', async (_e, srcPath, screenshotsDir) => {
  await requireScreenshotsDir(screenshotsDir)
  if (typeof srcPath !== 'string' || !approvedImageImports.delete(path.resolve(srcPath))) {
    throw new Error('Choose or drop an image first.')
  }
  if ((await fs.stat(srcPath)).size > 40 * 1024 * 1024) throw new Error('Image is too large to import.')
  const sourceMeta = await sharp(srcPath).metadata()
  if (!sourceMeta.width || !sourceMeta.height || sourceMeta.width * sourceMeta.height > 50_000_000) {
    throw new Error('Image dimensions are too large to import.')
  }
  await fs.mkdir(screenshotsDir, { recursive: true })
  const filePath = path.join(screenshotsDir, `import_${randomUUID()}.png`)
  await sharp(srcPath).png().toFile(filePath)
  const meta = await sharp(filePath).metadata()
  return { filePath, width: meta.width, height: meta.height }
})
// Crop overwrites the screenshot file in place, which made it permanently irreversible --
// the in-app undo only ever reverted the `annotations`/`version` metadata, never the actual
// pixels already written to disk. Keeping one real backup of the untouched original (made once,
// the first time a given screenshot is ever cropped, and never overwritten by a later crop)
// is what makes "restore the original" and "undo across a crop" both actually possible.
function originalBackupPath(imgPath) {
  const { dir, name, ext } = path.parse(imgPath)
  return path.join(dir, `${name}.original${ext}`)
}

handleMain('util:cropImage', async (_e, imgPath, box) => {
  await requireScreenshot(imgPath)
  const backupPath = originalBackupPath(imgPath)
  const hasBackup = await fs.access(backupPath).then(() => true).catch(() => false)
  if (!hasBackup) await fs.copyFile(imgPath, backupPath) // first crop ever on this screenshot -- save the true original
  const meta = await sharp(imgPath).metadata()
  const clamp = (n) => Math.min(1, Math.max(0, n))
  const left = Math.min(meta.width - 1, Math.round(clamp(Math.min(box.x1, box.x2)) * meta.width))
  const top = Math.min(meta.height - 1, Math.round(clamp(Math.min(box.y1, box.y2)) * meta.height))
  const right = Math.max(left + 1, Math.min(meta.width, Math.round(clamp(Math.max(box.x1, box.x2)) * meta.width)))
  const bottom = Math.max(top + 1, Math.min(meta.height, Math.round(clamp(Math.max(box.y1, box.y2)) * meta.height)))
  const width = right - left, height = bottom - top
  const tempPath = `${imgPath}.${randomUUID()}.tmp`
  try {
    await sharp(imgPath).extract({ left, top, width, height }).png().toFile(tempPath)
    await fs.rename(tempPath, imgPath)
  } finally {
    await fs.unlink(tempPath).catch(() => {})
  }
  const newMeta = await sharp(imgPath).metadata()
  return { width: newMeta.width, height: newMeta.height }
})
handleMain('util:hasOriginalBackup', async (_e, imgPath) => {
  await requireScreenshot(imgPath)
  return fs.access(originalBackupPath(imgPath)).then(() => true).catch(() => false)
})
handleMain('util:restoreOriginal', async (_e, imgPath) => {
  await requireScreenshot(imgPath)
  const backupPath = originalBackupPath(imgPath)
  const hasBackup = await fs.access(backupPath).then(() => true).catch(() => false)
  if (!hasBackup) throw new Error('No original backup is available for this screenshot.')
  await fs.copyFile(backupPath, imgPath)
  const newMeta = await sharp(imgPath).metadata()
  return { width: newMeta.width, height: newMeta.height }
})
