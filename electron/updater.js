// electron-updater ships as CommonJS; Node's ESM loader can't statically detect its named
// exports, so a named import silently fails at runtime ("does not provide an export named
// 'autoUpdater'"). Importing the default and destructuring at runtime is the standard fix.
import electronUpdaterPkg from 'electron-updater'
const { autoUpdater } = electronUpdaterPkg

// Wired and ready, but genuinely inert until someone points package.json's `build.publish.url`
// at a real static file host and runs `electron-builder --publish always` to upload a release
// there -- there's no such server today, so checkForUpdates() below fails closed (network
// error / 404) rather than throwing at the user. Swap the placeholder URL when that host
// exists and this starts working with zero other changes.
autoUpdater.autoDownload = false
autoUpdater.autoInstallOnAppQuit = false

let mainWindowRef = null

export function initAutoUpdater(mainWindow, logDebug) {
  mainWindowRef = mainWindow

  autoUpdater.on('error', (err) => {
    logDebug?.(`autoUpdater error: ${err?.message || err}`)
    mainWindowRef?.webContents.send('update:error', { message: err?.message || String(err) })
  })
  autoUpdater.on('update-available', (info) => {
    mainWindowRef?.webContents.send('update:available', { version: info.version })
  })
  autoUpdater.on('update-not-available', () => {
    mainWindowRef?.webContents.send('update:none')
  })
  autoUpdater.on('download-progress', (p) => {
    mainWindowRef?.webContents.send('update:progress', { percent: p.percent })
  })
  autoUpdater.on('update-downloaded', () => {
    mainWindowRef?.webContents.send('update:downloaded')
  })
}

export async function checkForUpdates() {
  try {
    await autoUpdater.checkForUpdates()
  } catch (e) {
    // No feed configured yet, or unreachable -- this is the expected steady state until a
    // release server exists, not a bug to surface loudly.
    mainWindowRef?.webContents.send('update:error', { message: e?.message || String(e) })
  }
}

export function downloadUpdate() {
  return autoUpdater.downloadUpdate()
}

export function quitAndInstall() {
  autoUpdater.quitAndInstall()
}
