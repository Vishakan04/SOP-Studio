import Store from 'electron-store'
import { safeStorage } from 'electron'

const store = new Store({
  name: 'sop-config',
  defaults: {
    hotkey: 'F8',
    lastProjectPath: '',
    windowBounds: null,
    theme: 'light',
    recordingQuality: 'low',
    recentProjects: [],
  },
})

export function getConfig() {
  return { ...store.store, openaiKey: getOpenaiKey() }
}

export function getOpenaiKey() {
  const encrypted = store.get('openaiKeyEncrypted')
  if (encrypted) {
    if (!safeStorage.isEncryptionAvailable()) return ''
    try { return safeStorage.decryptString(Buffer.from(encrypted, 'base64')) } catch { return '' }
  }
  const legacy = store.get('openaiKey') || ''
  if (legacy && safeStorage.isEncryptionAvailable()) {
    store.set('openaiKeyEncrypted', safeStorage.encryptString(legacy).toString('base64'))
    store.delete('openaiKey')
  }
  return legacy
}

export function setConfig(partial) {
  for (const [key, value] of Object.entries(partial)) {
    if (key === 'openaiKey') {
      if (value) {
        if (!safeStorage.isEncryptionAvailable()) throw new Error('Secure key storage is unavailable.')
        store.set('openaiKeyEncrypted', safeStorage.encryptString(value).toString('base64'))
      } else {
        store.delete('openaiKeyEncrypted')
      }
      store.delete('openaiKey')
    } else {
      store.set(key, value)
    }
  }
  return getConfig()
}

// Called whenever a project is saved or loaded, so the left-side Recent Projects panel always
// reflects what's actually been touched -- deduped by folder, most-recently-opened first.
export function touchRecentProject({ projectPath, manifestPath, name }) {
  const list = store.get('recentProjects') || []
  const filtered = list.filter((p) => p.projectPath !== projectPath)
  filtered.unshift({ projectPath, manifestPath, name, lastOpened: Date.now() })
  store.set('recentProjects', filtered.slice(0, 20))
  return store.get('recentProjects')
}

export function removeRecentProject(projectPath) {
  const list = store.get('recentProjects') || []
  store.set('recentProjects', list.filter((p) => p.projectPath !== projectPath))
  return store.get('recentProjects')
}

export default store
