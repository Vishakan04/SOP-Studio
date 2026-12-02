const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('sop', {
  getRecordingState: () => ipcRenderer.invoke('recording:getState'),
  overlayTogglePause: () => ipcRenderer.invoke('overlay:togglePause'),
  overlayStop: () => ipcRenderer.invoke('overlay:stop'),
  onOverlayUpdate: (cb) => {
    const listener = (_event, data) => cb(data)
    ipcRenderer.on('overlay:update', listener)
    return () => ipcRenderer.removeListener('overlay:update', listener)
  },
})
