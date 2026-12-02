const { contextBridge, ipcRenderer, webUtils } = require('electron')

contextBridge.exposeInMainWorld('sop', {
  // --- config / settings ---
  getConfig: () => ipcRenderer.invoke('config:get'),
  setConfig: (partial) => ipcRenderer.invoke('config:set', partial),

  // --- dialogs ---
  pickDirectory: () => ipcRenderer.invoke('dialog:pickDirectory'),
  pickProjectFile: () => ipcRenderer.invoke('dialog:pickProjectFile'),
  pickSaveDocx: (defaultName) => ipcRenderer.invoke('dialog:pickSaveDocx', defaultName),
  pickSaveHtml: (defaultName) => ipcRenderer.invoke('dialog:pickSaveHtml', defaultName),
  pickSavePdf: (defaultName) => ipcRenderer.invoke('dialog:pickSavePdf', defaultName),

  // --- project persistence ---
  createProject: (rootDir, meta) => ipcRenderer.invoke('project:create', rootDir, meta),
  saveProject: (projectPath, data) => ipcRenderer.invoke('project:save', projectPath, data),
  loadProject: (manifestPath) => ipcRenderer.invoke('project:load', manifestPath),
  getRecentProjects: () => ipcRenderer.invoke('project:getRecents'),
  removeRecentProject: (projectPath) => ipcRenderer.invoke('project:removeRecent', projectPath),
  listProjectFiles: (projectPath) => ipcRenderer.invoke('project:listFiles', projectPath),

  // --- capture ---
  captureNow: (screenshotsDir, source, captureContext) => ipcRenderer.invoke('capture:now', screenshotsDir, source, captureContext),
  onHotkeyCapture: (cb) => {
    const listener = (_e, payload) => cb(payload)
    ipcRenderer.on('capture:hotkey', listener)
    return () => ipcRenderer.removeListener('capture:hotkey', listener)
  },
  setHotkey: (accelerator) => ipcRenderer.invoke('capture:setHotkey', accelerator),
  getHotkeyStatus: () => ipcRenderer.invoke('util:getHotkeyStatus'),
  onHotkeyRegistered: (cb) => {
    const listener = (_e, data) => cb(data)
    ipcRenderer.on('hotkey:registered', listener)
    return () => ipcRenderer.removeListener('hotkey:registered', listener)
  },

  // --- AI ---
  generateCaption: (imgPath, annotations, prevCaption) =>
    ipcRenderer.invoke('ai:caption', imgPath, annotations, prevCaption),
  processText: (text, mode) => ipcRenderer.invoke('ai:processText', text, mode),
  ocrRegion: (imgPath, box) => ipcRenderer.invoke('ocr:recognize', imgPath, box),

  // --- export ---
  exportDocx: (outPath, data) => ipcRenderer.invoke('export:docx', outPath, data),
  exportHtml: (outPath, data) => ipcRenderer.invoke('export:html', outPath, data),
  exportPdf: (outPath, data) => ipcRenderer.invoke('export:pdf', outPath, data),

  // --- recording (video capture + floating overlay) ---
  startRecording: (projectPath, source) => ipcRenderer.invoke('recording:start', projectPath, source),
  listRecordingSources: () => ipcRenderer.invoke('recording:listSources'),
  openBrowserPage: (url) => ipcRenderer.invoke('recording:openBrowserPage', url),
  refreshBrowserPage: () => ipcRenderer.invoke('recording:refreshBrowserPage'),
  getRecordingState: () => ipcRenderer.invoke('recording:getState'),
  drainPendingTyping: () => ipcRenderer.invoke('recording:drainPendingTyping'),
  appendVideoChunk: (buffer) => ipcRenderer.invoke('recording:appendVideoChunk', buffer),
  notifyStepCaptured: (count) => ipcRenderer.invoke('recording:notifyStep', count),
  finishRecording: () => ipcRenderer.invoke('recording:finish'),
  onStopRequested: (cb) => {
    const listener = () => cb()
    ipcRenderer.on('recording:stop-requested', listener)
    return () => ipcRenderer.removeListener('recording:stop-requested', listener)
  },
  onPauseToggled: (cb) => {
    const listener = (_e, isPaused) => cb(isPaused)
    ipcRenderer.on('recording:pause-toggled', listener)
    return () => ipcRenderer.removeListener('recording:pause-toggled', listener)
  },
  // overlay window -> main relay (the overlay has no MediaRecorder of its own)
  overlayTogglePause: () => ipcRenderer.invoke('overlay:togglePause'),
  overlayStop: () => ipcRenderer.invoke('overlay:stop'),
  onOverlayUpdate: (cb) => {
    const listener = (_e, data) => cb(data)
    ipcRenderer.on('overlay:update', listener)
    return () => ipcRenderer.removeListener('overlay:update', listener)
  },

  // --- auto-update ---
  getAppVersion: () => ipcRenderer.invoke('util:getAppVersion'),
  checkForUpdates: () => ipcRenderer.invoke('update:check'),
  downloadUpdate: () => ipcRenderer.invoke('update:download'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onUpdateAvailable: (cb) => {
    const listener = (_e, data) => cb(data)
    ipcRenderer.on('update:available', listener)
    return () => ipcRenderer.removeListener('update:available', listener)
  },
  onUpdateNone: (cb) => {
    const listener = () => cb()
    ipcRenderer.on('update:none', listener)
    return () => ipcRenderer.removeListener('update:none', listener)
  },
  onUpdateError: (cb) => {
    const listener = (_e, data) => cb(data)
    ipcRenderer.on('update:error', listener)
    return () => ipcRenderer.removeListener('update:error', listener)
  },
  onUpdateProgress: (cb) => {
    const listener = (_e, data) => cb(data)
    ipcRenderer.on('update:progress', listener)
    return () => ipcRenderer.removeListener('update:progress', listener)
  },
  onUpdateDownloaded: (cb) => {
    const listener = () => cb()
    ipcRenderer.on('update:downloaded', listener)
    return () => ipcRenderer.removeListener('update:downloaded', listener)
  },

  // --- misc ---
  debugLog: (msg) => ipcRenderer.invoke('util:debugLog', msg),
  readImageDataUrl: (p) => ipcRenderer.invoke('util:readImageDataUrl', p),
  readImageThumbnailDataUrl: (p) => ipcRenderer.invoke('util:readImageThumbnailDataUrl', p),
  cropImage: (imgPath, box) => ipcRenderer.invoke('util:cropImage', imgPath, box),
  hasOriginalBackup: (imgPath) => ipcRenderer.invoke('util:hasOriginalBackup', imgPath),
  restoreOriginal: (imgPath) => ipcRenderer.invoke('util:restoreOriginal', imgPath),
  openPath: (p) => ipcRenderer.invoke('util:openPath', p),
  pickImage: () => ipcRenderer.invoke('dialog:pickImage'),
  importImage: (srcPath, screenshotsDir) => ipcRenderer.invoke('project:importImage', srcPath, screenshotsDir),
  // Electron removed File.path from the renderer; this is the sanctioned way to resolve a
  // dragged-in file to its real filesystem path.
  getDroppedFilePath: (file) => {
    const filePath = webUtils.getPathForFile(file)
    return filePath ? ipcRenderer.invoke('project:approveDroppedImage', filePath) : Promise.resolve(null)
  },
})
