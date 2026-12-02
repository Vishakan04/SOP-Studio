import { useEffect, useState } from 'react'
import { useAppStore } from '../lib/store.js'

// Always-on-screen right-edge tab + slide-in panel. Purely app-level settings now -- the
// document metadata (Lesson/Demo/Title/Objective/Tools/Prerequisites) that used to live here
// moved to its own in-canvas Title Slide (a real, deletable step matching the reference doc's
// own cover page), so this panel only holds things that apply to the app itself.
export default function SettingsPanel() {
  const theme = useAppStore((s) => s.theme)

  const [open, setOpen] = useState(false)
  const [apiKey, setApiKey] = useState('')
  const [hasApiKey, setHasApiKey] = useState(false)
  const [apiKeyError, setApiKeyError] = useState('')
  const [hotkey, setHotkey] = useState('F8')
  const [recordingQuality, setRecordingQuality] = useState('low')
  const [appVersion, setAppVersion] = useState('')
  const [updateStatus, setUpdateStatus] = useState(null) // 'checking' | 'none' | 'error' | null

  useEffect(() => {
    window.sop.getConfig().then((c) => {
      setHasApiKey(!!c.hasOpenAIKey)
      setHotkey(c.hotkey || 'F8')
      setRecordingQuality(c.recordingQuality || 'low')
    })
    window.sop.getAppVersion().then(setAppVersion)
    const offNone = window.sop.onUpdateNone(() => setUpdateStatus('none'))
    const offError = window.sop.onUpdateError(() => setUpdateStatus('error'))
    return () => { offNone(); offError() }
  }, [])

  function onCheckUpdates() {
    setUpdateStatus('checking')
    window.sop.checkForUpdates()
  }

  function onHotkeyBlur() {
    window.sop.setConfig({ hotkey })
    window.sop.setHotkey(hotkey)
  }

  function onApiKeyBlur() {
    if (!apiKey.trim()) return
    setApiKeyError('')
    window.sop.setConfig({ openaiKey: apiKey.trim() }).then(() => {
      setHasApiKey(true)
      setApiKey('')
    }).catch((err) => setApiKeyError(err.message || String(err)))
  }

  function removeApiKey() {
    window.sop.setConfig({ openaiKey: '' }).then(() => {
      setHasApiKey(false)
      setApiKey('')
      setApiKeyError('')
    }).catch((err) => setApiKeyError(err.message || String(err)))
  }

  function onRecordingQualityChange(value) {
    setRecordingQuality(value)
    window.sop.setConfig({ recordingQuality: value })
  }

  function toggleTheme() {
    const next = theme === 'dark' ? 'light' : 'dark'
    useAppStore.setState({ theme: next })
    document.documentElement.dataset.theme = next
    window.sop.setConfig({ theme: next })
  }

  return (
    <>
      {/* Edge tab -- always visible, opens/closes the panel */}
      <button
        onClick={() => setOpen((o) => !o)}
        title="Settings"
        className={`fixed top-1/2 -translate-y-1/2 z-40 w-8 h-20 rounded-l-xl bg-surface-2 border border-r-0 border-surface-border
          flex items-center justify-center text-text-mid hover:bg-surface-1 hover:text-accent hover:w-9 transition-all duration-200`}
        style={{ right: open ? 356 : 16 }}
      >
        <span className="text-lg">{open ? '›' : '⚙'}</span>
      </button>

      {/* Slide-in panel */}
      <div
        className={`fixed top-4 right-4 h-[calc(100%-2rem)] w-[340px] app-card overflow-hidden z-30
          transition-transform duration-300 ease-out flex flex-col ${open ? 'translate-x-0' : 'translate-x-[calc(100%+1rem)]'}`}
      >
        <div className="p-5 pb-3 border-b border-surface-border flex items-center justify-between shrink-0">
          <h2 className="text-base font-semibold">Settings</h2>
          <button onClick={toggleTheme} title="Toggle day/night mode" className="w-8 h-8 rounded-full bg-surface-2 hover:bg-surface-border flex items-center justify-center transition-colors">
            {theme === 'dark' ? '🌙' : '☀️'}
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          <div>
            <label className="block text-xs font-semibold text-text-dim mb-1">Capture Hotkey</label>
            <input
              value={hotkey}
              onChange={(e) => setHotkey(e.target.value)}
              onBlur={onHotkeyBlur}
              placeholder="F8"
              className="w-full rounded-lg bg-surface-2 border border-surface-border px-3 py-2 text-sm focus:outline-none focus:border-accent"
            />
            <p className="text-xs text-text-dim mt-1">Electron accelerator format, e.g. F8, CommandOrControl+Shift+S.</p>
          </div>

          <div>
            <label className="block text-xs font-semibold text-text-dim mb-1">Session Recording Quality</label>
            <select
              value={recordingQuality}
              onChange={(e) => onRecordingQualityChange(e.target.value)}
              className="w-full rounded-lg bg-surface-2 border border-surface-border px-3 py-2 text-sm focus:outline-none focus:border-accent"
            >
              <option value="low">Low — smallest file, 8 fps (downscaled)</option>
              <option value="medium">Medium — balanced, 12 fps (downscaled)</option>
              <option value="high">High — your screen's native resolution, 20 fps</option>
              <option value="ultra">Ultra — native resolution, smoothest 30 fps (largest files)</option>
            </select>
            <p className="text-xs text-text-dim mt-1">Only affects the background session video, not your exported screenshots — those always stay full quality. High/Ultra record at your actual screen resolution instead of downscaling. Applies to the next recording you start.</p>
          </div>

          <div>
            <label className="block text-xs font-semibold text-text-dim mb-1">OpenAI API Key</label>
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              onBlur={onApiKeyBlur}
              placeholder={hasApiKey ? 'Key saved — enter a new one to replace it' : 'sk-...'}
              className="w-full rounded-lg bg-surface-2 border border-surface-border px-3 py-2 text-sm focus:outline-none focus:border-accent"
            />
            {hasApiKey && <button onClick={removeApiKey} className="mt-1 text-xs text-danger hover:underline">Remove saved key</button>}
            {apiKeyError && <p className="mt-1 text-xs text-danger">{apiKeyError}</p>}
          </div>
        </div>

        <div className="p-4 border-t border-surface-border shrink-0 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs text-text-dim">SOP Studio {appVersion && `v${appVersion}`}</span>
            <button onClick={onCheckUpdates} className="text-xs text-accent hover:underline">
              {updateStatus === 'checking' ? 'Checking…' : 'Check for Updates'}
            </button>
          </div>
          {updateStatus === 'none' && <div className="text-xs text-text-dim">You're on the latest version.</div>}
          {updateStatus === 'error' && <div className="text-xs text-text-dim">Couldn't reach the update server.</div>}
        </div>
      </div>
    </>
  )
}
