import { useEffect, useRef, useState } from 'react'
import { useAppStore } from './lib/store.js'
import { beginScreenRecording, cancelPreparedBrowserPageStream, prepareBrowserPageStream, pauseScreenRecording, resumeScreenRecording, stopScreenRecording } from './lib/recorder.js'
import Sidebar from './components/Sidebar.jsx'
import Toolbar from './components/Toolbar.jsx'
import CanvasEditor from './components/CanvasEditor.jsx'
import BlockEditor from './components/BlockEditor.jsx'
import CaptionBar from './components/CaptionBar.jsx'
import TitleSlide from './components/TitleSlide.jsx'
import SettingsPanel from './components/SettingsPanel.jsx'
import ReviewPage from './components/ReviewPage.jsx'
import RecentProjectsPanel from './components/RecentProjectsPanel.jsx'
import { plainTextOf } from './lib/richCaption.js'
import CommandPalette from './components/CommandPalette.jsx'
import ShortcutsHelp from './components/ShortcutsHelp.jsx'
import SourcePickerDialog from './components/SourcePickerDialog.jsx'
import { ToastHost, ConfirmDialogHost } from './components/UiOverlays.jsx'
import { toast } from './lib/ui.js'

// ai.js catches its own request errors and returns a message string instead of throwing, so a
// missing/invalid API key comes back looking like any other successful caption -- this is the
// one place that distinguishes "real answer" from "error dressed up as an answer" before it
// gets written into a step's caption.
function isAiErrorResult(text) {
  return typeof text === 'string' && (text.startsWith('AI Error:') || text.startsWith('API Key Error'))
}

function enteredTextCaption(text) {
  return text ? `Entered: ${text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}` : ''
}

function withEnteredText(caption, step) {
  const entered = enteredTextCaption(step.enteredText)
  return entered ? `${caption} — ${entered}` : caption
}

function HeaderTitleDialog({ onSubmit, onClose }) {
  const [title, setTitle] = useState('')
  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 animate-fade-in" onClick={onClose}>
      <div className="w-[380px] app-card p-5" onClick={(e) => e.stopPropagation()}>
        <h2 className="text-base font-semibold mb-3">New Section Header</h2>
        <input
          autoFocus
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && title.trim()) onSubmit(title.trim())
            if (e.key === 'Escape') onClose()
          }}
          placeholder="e.g. Install ManageEngine Log360"
          className="w-full rounded-lg bg-surface-2 border border-surface-border px-3 py-2 text-sm focus:outline-none focus:border-accent"
        />
        <div className="flex gap-2 mt-4">
          <button onClick={onClose} className="flex-1 h-9 rounded-lg bg-surface-2 hover:bg-surface-border text-sm transition-colors">Cancel</button>
          <button
            onClick={() => title.trim() && onSubmit(title.trim())}
            disabled={!title.trim()}
            className="flex-1 h-9 rounded-lg bg-accent hover:bg-accent-hover disabled:opacity-40 text-white text-sm font-medium transition-colors"
          >
            Add Section
          </button>
        </div>
      </div>
    </div>
  )
}

// Code/Note steps get their own editable BlockEditor now -- this stays only for Section Header,
// which is (and stays) a single-line label edited via CaptionBar above.
function NonImagePreview({ step }) {
  return (
    <div className="flex-1 min-h-0 app-card overflow-hidden mx-4 mb-4 flex items-center justify-center">
      <div className="max-w-lg w-full mx-8 text-center">
        <div className="text-text-dim text-sm mb-3 uppercase tracking-wide">Section Header</div>
        <div className="text-xl font-medium">{step.caption}</div>
      </div>
    </div>
  )
}

export default function App() {
  const steps = useAppStore((s) => s.steps)
  const currentIndex = useAppStore((s) => s.currentIndex)
  const meta = useAppStore((s) => s.meta)
  const setProject = useAppStore((s) => s.setProject)
  const addStep = useAppStore((s) => s.addStep)
  const insertStep = useAppStore((s) => s.insertStep)
  const updateStep = useAppStore((s) => s.updateStep)
  const undoStack = useAppStore((s) => s.undoStack)
  const redoStack = useAppStore((s) => s.redoStack)
  const isRecording = useAppStore((s) => s.isRecording)
  const setStatus = useAppStore((s) => s.setStatus)
  const status = useAppStore((s) => s.status)
  const view = useAppStore((s) => s.view)
  const setView = useAppStore((s) => s.setView)

  const setCurrentIndex = useAppStore((s) => s.setCurrentIndex)

  const [exporting, setExporting] = useState(false)
  const [hotkeyWarning, setHotkeyWarning] = useState(null)
  const [headerDialog, setHeaderDialog] = useState(null) // { index } while the title prompt is open
  const [saveState, setSaveState] = useState('idle') // 'idle' | 'saving' | 'saved' | 'error'
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [batchProgress, setBatchProgress] = useState(null) // { done, total } | null
  const batchCancelRef = useRef(false)
  const [exportMenuOpen, setExportMenuOpen] = useState(false)
  const [captionBusy, setCaptionBusy] = useState(null) // 'caption' | 'spell' | null -- visible feedback while an AI call is in flight
  const [updateInfo, setUpdateInfo] = useState(null) // { status: 'available'|'downloading'|'ready', version?, percent? }
  const [sourcePickerOpen, setSourcePickerOpen] = useState(false)
  const stoppingRef = useRef(false)
  const captionQueueRef = useRef(Promise.resolve())
  const pendingCapturesRef = useRef(new Set())

  // "?" opens the shortcuts help, Ctrl+Z/Ctrl+Shift+Z undo/redo -- all ignored while typing in a
  // text field so a literal "?" doesn't pop a dialog, and so the field's own native text-undo
  // (character-level, inside that one box) wins over jumping the whole app back a step.
  useEffect(() => {
    function onKey(e) {
      const tag = e.target.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || e.target.isContentEditable) return
      if (e.key === '?') { e.preventDefault(); setShortcutsOpen((o) => !o) }
      // Undo/redo is disabled during an active recording session -- every auto-captured
      // screenshot pushes an undo snapshot (so you can undo *other* edits made right after it),
      // but that also meant Ctrl+Z mid-recording silently deleted the screenshot you just took,
      // with no obvious way to tell what had just vanished. A captured screenshot must never be
      // something undo can quietly take back while you're still live.
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        if (useAppStore.getState().isRecording) return
        if (e.shiftKey) useAppStore.getState().redo()
        else useAppStore.getState().undo()
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault()
        if (useAppStore.getState().isRecording) return
        useAppStore.getState().redo()
      }
      // Backspace/Delete removes the selected highlight/blur box -- previously only reachable
      // via the toolbar's Delete button, which isn't where users reach first for "remove this."
      if ((e.key === 'Backspace' || e.key === 'Delete') && useAppStore.getState().selectedAnnotationIndex != null) {
        e.preventDefault()
        editorRef.current?.deleteSelected()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Auto-update banner: silent until there's actually something to act on -- "no update"/
  // "feed unreachable" (the steady state until a real release server exists) never surface here.
  useEffect(() => {
    const offAvail = window.sop.onUpdateAvailable(({ version }) => setUpdateInfo({ status: 'available', version }))
    const offProgress = window.sop.onUpdateProgress(({ percent }) => setUpdateInfo({ status: 'downloading', percent }))
    const offDownloaded = window.sop.onUpdateDownloaded(() => setUpdateInfo({ status: 'ready' }))
    return () => { offAvail(); offProgress(); offDownloaded() }
  }, [])
  const editorRef = useRef(null)
  const stateRef = useRef()
  const autosaveTimer = useRef(null)
  stateRef.current = { steps, meta, currentIndex, projectPath: useAppStore.getState().projectPath, screenshotsDir: useAppStore.getState().screenshotsDir }

  // Autosave: every step/meta edit used to sit in memory only, so a crash or an accidental
  // close threw away the whole session unless the user remembered to click Save. Debounce the
  // write so rapid edits (typing a caption, dragging a box) don't hammer the disk.
  useEffect(() => {
    const { projectPath } = useAppStore.getState()
    if (!projectPath) return
    clearTimeout(autosaveTimer.current)
    autosaveTimer.current = setTimeout(async () => {
      setSaveState('saving')
      try {
        await window.sop.saveProject(projectPath, {
          meta, steps,
          nextShotSeq: useAppStore.getState().nextShotSeq,
          history: useAppStore.getState().history,
        })
        if (useAppStore.getState().projectPath === projectPath) setSaveState('saved')
      } catch (err) {
        if (useAppStore.getState().projectPath === projectPath) setSaveState('error')
        window.sop.debugLog(`autosave failed: ${err.message || err}`)
      }
    }, 1200)
    return () => clearTimeout(autosaveTimer.current)
  }, [steps, meta])

  useEffect(() => {
    const offCapture = window.sop.onHotkeyCapture((payload) => {
      const task = doCapture(payload)
      pendingCapturesRef.current.add(task)
      task.catch((err) => {
        window.sop.debugLog(`capture failed: ${err.message || err}`)
        setStatus(`Capture failed: ${err.message || err}`)
      }).finally(() => pendingCapturesRef.current.delete(task))
    })
    // These two only ever fire while a recording session is active -- the overlay window has
    // no MediaRecorder of its own, so its Pause/Stop buttons relay through main to us here.
    const offStop = window.sop.onStopRequested(() => stopRecording())
    const offPause = window.sop.onPauseToggled((isPaused) => {
      if (isPaused) pauseScreenRecording()
      else resumeScreenRecording()
    })
    // Global hotkey registration can silently fail (already claimed by another app, or an
    // invalid accelerator) -- surface that instead of leaving the user pressing a dead key.
    window.sop.getHotkeyStatus().then(({ accelerator, ok }) => setHotkeyWarning(ok ? null : accelerator))
    const offHotkeyReg = window.sop.onHotkeyRegistered(({ accelerator, ok }) => setHotkeyWarning(ok ? null : accelerator))
    return () => { offCapture(); offStop(); offPause(); offHotkeyReg() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Apply the persisted theme once on launch -- everything after this is the toggle in
  // SettingsPanel writing both the store and this same data-attribute together.
  useEffect(() => {
    window.sop.getConfig().then((cfg) => {
      const theme = cfg.theme || 'light'
      useAppStore.setState({ theme })
      document.documentElement.dataset.theme = theme
    })
  }, [])

  useEffect(() => {
    const step = currentIndex >= 0 ? steps[currentIndex] : null
    if (step?.type === 'image') {
      const num = useAppStore.getState().stepNumberFor(currentIndex)
      setStatus(`Editing Step ${num}${step.shotSeq ? ` · Screenshot #${step.shotSeq}` : ''}`)
    } else {
      setStatus('Ready')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentIndex])

  async function doCapture(payload = {}) {
    const { screenshotsDir, recordingSource, projectPath: projectAtStart } = useAppStore.getState()
    if (!screenshotsDir) return
    const { filePath, width, height, relX, relY } = await window.sop.captureNow(screenshotsDir, recordingSource, payload.captureContext)
    if (useAppStore.getState().projectPath !== projectAtStart) return
    const typedText = typeof payload.typedText === 'string' ? payload.typedText.trim().slice(0, 240) : ''
    const enteredCaption = enteredTextCaption(typedText)
    const initialCaption = enteredCaption || 'New Step'
    const priorSteps = useAppStore.getState().steps
    // The AI only needs plain wording for continuity context, not our <b>/<span> markup.
    const prevCaption = priorSteps.length ? plainTextOf(priorSteps[priorSteps.length - 1].caption) : 'None'

    // Highlight box hugs the actual click/cursor position (same ±px feel as the original
    // Python app: 60px wide margin, 30px above, 40px below), clamped to the image.
    const bx = 60 / width, byTop = 30 / height, byBot = 40 / height
    const cx = typeof relX === 'number' ? relX : 0.5
    const cy = typeof relY === 'number' ? relY : 0.5
    const exact = payload.highlightBox
    const validExact = exact && [exact.x1, exact.y1, exact.x2, exact.y2].every(Number.isFinite) &&
      exact.x1 >= 0 && exact.y1 >= 0 && exact.x2 <= 1 && exact.y2 <= 1 && exact.x2 > exact.x1 && exact.y2 > exact.y1
    const box = validExact ? { type: 'box', ...exact, color: '#F79646' } : {
      type: 'box',
      x1: Math.max(0, cx - bx), y1: Math.max(0, cy - byTop),
      x2: Math.min(1, cx + bx), y2: Math.min(1, cy + byBot),
      color: '#F79646',
    }

    useAppStore.getState().pushUndoSnapshot('capture screenshot')
    const shotSeq = useAppStore.getState().takeShotSeq()
    const step = { type: 'image', imgPath: filePath, caption: initialCaption, enteredText: typedText, annotations: [box], border: false, shotSeq }
    addStep(step)
    const projectAtCapture = useAppStore.getState().projectPath
    if (useAppStore.getState().isRecording) {
      const count = useAppStore.getState().steps.filter((s) => s.type === 'image' && s.imgPath).length
      window.sop.notifyStepCaptured(count)
    }

    const updateCaptured = (caption, expected) => {
      const state = useAppStore.getState()
      if (state.projectPath !== projectAtCapture) return
      const index = state.steps.findIndex((s) => s.type === 'image' && s.imgPath === filePath && s.shotSeq === shotSeq)
      if (index >= 0 && (!expected || state.steps[index].caption === expected)) updateStep(index, { caption })
    }

    // No API key? Capture everything silently and move on -- captions stay editable, and the
    // AI Caption button applies AI to any step later, once a key is added in Settings.
    const task = captionQueueRef.current.then(async () => {
      if (useAppStore.getState().projectPath !== projectAtCapture) return
      const cfg = await window.sop.getConfig()
      if (!cfg.hasOpenAIKey) return
      updateCaptured('Processing...', initialCaption)
      const caption = await window.sop.generateCaption(filePath, step.annotations, prevCaption)
      if (isAiErrorResult(caption)) {
        updateCaptured(initialCaption, 'Processing...')
        window.sop.debugLog(`auto caption failed: ${caption}`)
      } else {
        updateCaptured(enteredCaption ? `${caption} — ${enteredCaption}` : caption, 'Processing...')
      }
    })
    captionQueueRef.current = task.catch((err) => {
      updateCaptured(initialCaption, 'Processing...')
      window.sop.debugLog(`auto caption failed: ${err.message || err}`)
    })
  }

  // Shared by the New button and Record: everything (screenshots, video, the .docx) lives
  // under one project folder, so both entry points funnel through the same folder picker.
  async function ensureProject() {
    const existing = useAppStore.getState().projectPath
    if (existing) return useAppStore.getState()
    const root = await window.sop.pickDirectory()
    if (!root) return null
    const { projectPath, screenshotsDir } = await window.sop.createProject(root, meta)
    setProject({ projectPath, screenshotsDir, meta, steps: [{ type: 'title' }] })
    return useAppStore.getState()
  }

  async function onNewProject() {
    const root = await window.sop.pickDirectory()
    if (!root) return
    try { await saveCurrentProject() }
    catch (err) { toast(`Save the current project before switching: ${err.message || err}`); return }
    try {
      const { projectPath, screenshotsDir } = await window.sop.createProject(root, meta)
      setProject({ projectPath, screenshotsDir, meta, steps: [{ type: 'title' }] })
    } catch (err) {
      toast(`Couldn't create project: ${err.message || err}`)
    }
  }

  async function saveCurrentProject() {
    const { projectPath, meta, steps, nextShotSeq, history } = useAppStore.getState()
    if (!projectPath) return
    return window.sop.saveProject(projectPath, { meta, steps, nextShotSeq, history })
  }

  async function onSaveProject() {
    if (!useAppStore.getState().projectPath) { toast('No active project. Click New first.'); return }
    try { await saveCurrentProject(); setSaveState('saved') }
    catch (err) { setSaveState('error'); toast(`Save failed: ${err.message || err}`) }
  }

  async function onLoadProject() {
    const manifestPath = await window.sop.pickProjectFile()
    if (!manifestPath) return
    try { await saveCurrentProject() }
    catch (err) { toast(`Save the current project before switching: ${err.message || err}`); return }
    try {
      const data = await window.sop.loadProject(manifestPath)
      setProject(data)
    } catch (err) {
      toast(`Couldn't open project: ${err.message || err}`)
    }
  }

  function onInsertStep(index, kind) {
    useAppStore.getState().pushUndoSnapshot(`insert ${kind === 'header' ? 'section header' : kind === 'title' ? 'title page' : kind}`)
    if (kind === 'header') {
      // window.prompt() is a silent no-op inside Electron renderers -- that's why the old
      // Section Header button appeared dead. A proper in-app dialog instead.
      setHeaderDialog({ index })
    } else if (kind === 'code') {
      insertStep(index, { type: 'code', caption: "print('Code')" })
    } else if (kind === 'note') {
      insertStep(index, { type: 'note', caption: 'At this stage, ...' })
    } else if (kind === 'title') {
      insertStep(index, { type: 'title' })
    } else {
      // Sub-step starts empty: the preview shows a framed drop zone where the user drags an
      // image in or clicks to browse. No placeholder file is written until they pick one.
      insertStep(index, { type: 'image', imgPath: null, caption: 'New Step', annotations: [], border: false })
    }
  }

  async function onToggleRecord() {
    if (useAppStore.getState().isRecording) { await stopRecording(); return }
    setSourcePickerOpen(true)
  }

  async function onSourceConfirmed(source) {
    setSourcePickerOpen(false)
    let started = false
    try {
      if (source.type === 'browserPage') prepareBrowserPageStream()
      const project = await ensureProject()
      if (!project) { await cancelPreparedBrowserPageStream(); return } // user cancelled the folder picker
      const { sourceId, nativeWidth, nativeHeight } = await window.sop.startRecording(project.projectPath, source)
      started = true
      await beginScreenRecording(sourceId, { nativeWidth, nativeHeight, region: source.region, sourceType: source.type })
      useAppStore.setState({ isRecording: true, recordingSource: source })
    } catch (e) {
      await cancelPreparedBrowserPageStream()
      if (started) await window.sop.finishRecording().catch(() => {})
      toast(`Couldn't start recording: ${e.message || e}`)
    }
  }

  async function stopRecording() {
    if (stoppingRef.current) return
    stoppingRef.current = true
    let error = null
    try {
      const finalTyping = await window.sop.drainPendingTyping()
      if (finalTyping) await doCapture(finalTyping)
      // Browser-page typing is sent from its isolated preload; allow its final input event
      // and the screenshot dispatch to reach this renderer before closing the session.
      await new Promise((resolve) => setTimeout(resolve, 350))
      await Promise.allSettled([...pendingCapturesRef.current])
    } catch (err) { error = err }
    try { await stopScreenRecording() } catch (err) { error = err }
    try { await window.sop.finishRecording() } catch (err) { error ||= err }
    useAppStore.setState({ isRecording: false, recordingSource: null })
    stoppingRef.current = false
    if (error) toast(`Recording stopped with an error: ${error.message || error}`)
  }

  function onDelete() { editorRef.current?.deleteSelected() }

  function onToggleBorder() {
    const { currentIndex, steps } = useAppStore.getState()
    if (currentIndex < 0) return
    useAppStore.getState().pushUndoSnapshot('toggle border')
    updateStep(currentIndex, { border: !steps[currentIndex].border })
  }

  async function onRegenerateCaption() {
    const { currentIndex, steps } = useAppStore.getState()
    const step = steps[currentIndex]
    if (!step || step.type !== 'image') return
    const original = step.caption
    const projectAtStart = useAppStore.getState().projectPath
    const findStep = () => {
      const state = useAppStore.getState()
      if (state.projectPath !== projectAtStart) return -1
      return state.steps.findIndex((s) => s === step ||
        (s.type === 'image' && s.imgPath === step.imgPath && s.shotSeq === step.shotSeq))
    }
    useAppStore.getState().pushUndoSnapshot('AI caption')
    setCaptionBusy('caption')
    updateStep(currentIndex, { caption: 'Generating...' })
    const prev = currentIndex > 0 ? plainTextOf(steps[currentIndex - 1].caption) : 'None'
    try {
      const caption = await window.sop.generateCaption(step.imgPath, step.annotations, prev)
      const index = findStep()
      if (index < 0 || useAppStore.getState().steps[index].caption !== 'Generating...') return
      if (isAiErrorResult(caption)) { updateStep(index, { caption: original }); toast(caption); return }
      updateStep(index, { caption: withEnteredText(caption, step) })
    } catch (err) {
      const index = findStep()
      if (index >= 0 && useAppStore.getState().steps[index].caption === 'Generating...') updateStep(index, { caption: original })
      toast(`AI Caption failed: ${err.message || err}`)
    } finally {
      setCaptionBusy(null)
    }
  }

  // Walks every image step through the same AI captioning call the single-step "AI Caption"
  // button uses, sequentially (each caption feeds the next as "prevCaption", same as live
  // capture), so a 30-step SOP doesn't need 30 individual clicks.
  async function onRegenerateAll() {
    const cfg = await window.sop.getConfig()
    if (!cfg.hasOpenAIKey) { toast('Add an OpenAI API key in Settings first.'); return }
    const projectAtStart = useAppStore.getState().projectPath
    const imageRefs = useAppStore.getState().steps.filter((s) => s.type === 'image' && s.imgPath)
    if (!imageRefs.length) return

    useAppStore.getState().pushUndoSnapshot('regenerate all captions') // one snapshot for the whole batch, not per-step
    batchCancelRef.current = false
    setBatchProgress({ done: 0, total: imageRefs.length })
    let prevCaption = 'None'
    for (let k = 0; k < imageRefs.length; k++) {
      if (batchCancelRef.current || useAppStore.getState().projectPath !== projectAtStart) break
      const ref = imageRefs[k]
      const findIndex = () => useAppStore.getState().steps.findIndex((s) =>
        s.type === 'image' && s.imgPath === ref.imgPath && s.shotSeq === ref.shotSeq)
      const idx = findIndex()
      if (idx < 0) continue
      const original = useAppStore.getState().steps[idx]
      updateStep(idx, { caption: 'Generating...' })
      try {
        const caption = await window.sop.generateCaption(original.imgPath, original.annotations, prevCaption)
        if (useAppStore.getState().projectPath !== projectAtStart) break
        const currentIndex = findIndex()
        if (currentIndex < 0 || useAppStore.getState().steps[currentIndex].caption !== 'Generating...') continue
        if (isAiErrorResult(caption)) {
          // A missing/invalid key fails identically on every remaining step -- stop the whole
          // batch on one alert instead of silently stamping "API Key Error..." into every caption.
          updateStep(currentIndex, { caption: original.caption })
          toast(caption)
          break
        }
        const fullCaption = withEnteredText(caption, original)
        updateStep(currentIndex, { caption: fullCaption })
        prevCaption = plainTextOf(fullCaption)
      } catch {
        const currentIndex = findIndex()
        if (useAppStore.getState().projectPath === projectAtStart && currentIndex >= 0 &&
            useAppStore.getState().steps[currentIndex].caption === 'Generating...') {
          updateStep(currentIndex, { caption: original.caption })
        }
      }
      setBatchProgress({ done: k + 1, total: imageRefs.length })
    }
    setBatchProgress(null)
  }
  function onCancelBatch() { batchCancelRef.current = true }

  async function onSpellCheck() {
    const { currentIndex, steps } = useAppStore.getState()
    const step = steps[currentIndex]
    if (!step) return
    const projectAtStart = useAppStore.getState().projectPath
    useAppStore.getState().pushUndoSnapshot('spell check')
    setCaptionBusy('spell')
    try {
      const fixed = await window.sop.processText(step.caption, 'spell')
      if (isAiErrorResult(fixed)) { toast(fixed); return }
      const state = useAppStore.getState()
      if (state.projectPath !== projectAtStart) return
      const index = step.type === 'image'
        ? state.steps.findIndex((s) => s.type === 'image' && s.imgPath === step.imgPath && s.shotSeq === step.shotSeq)
        : currentIndex
      if (index >= 0 && state.steps[index]?.type === step.type && state.steps[index].caption === step.caption) updateStep(index, { caption: fixed })
    } catch (err) {
      toast(`Spell Check failed: ${err.message || err}`)
    } finally {
      setCaptionBusy(null)
    }
  }

  function onDownloadUpdate() {
    setUpdateInfo({ status: 'downloading', percent: 0 })
    window.sop.downloadUpdate()
  }
  function onInstallUpdate() {
    window.sop.installUpdate()
  }

  async function onExport() {
    const { projectPath, meta, steps } = useAppStore.getState()
    const defaultName = `${meta.less}-${meta.demo}.docx`.replace(/\s+/g, '_')
    const outPath = projectPath
      ? `${projectPath}\\${defaultName}`
      : await window.sop.pickSaveDocx(defaultName)
    if (!outPath) return
    setExporting(true)
    try {
      const finalPath = await window.sop.exportDocx(outPath, { meta, steps })
      await window.sop.openPath(finalPath)
    } catch (e) {
      toast(`Export failed: ${e.message || e}`)
    } finally {
      setExporting(false)
    }
  }

  async function onExportPdf() {
    const { meta, steps } = useAppStore.getState()
    const defaultName = `${meta.less}-${meta.demo}.pdf`.replace(/\s+/g, '_')
    const outPath = await window.sop.pickSavePdf(defaultName)
    if (!outPath) return
    setExporting(true)
    try {
      const finalPath = await window.sop.exportPdf(outPath, { meta, steps })
      await window.sop.openPath(finalPath)
    } catch (e) {
      toast(`PDF export failed: ${e.message || e}`)
    } finally {
      setExporting(false)
      setExportMenuOpen(false)
    }
  }

  const step = currentIndex >= 0 ? steps[currentIndex] : null

  // Command palette contents: the fixed actions, plus one dynamic "jump to" entry per step so
  // a long SOP is searchable by caption instead of only scrollable.
  const commands = [
    { id: 'new', label: 'New Project', hint: 'New', action: onNewProject },
    { id: 'save', label: 'Save Project', hint: 'Save', action: onSaveProject },
    { id: 'load', label: 'Load Project', hint: 'Load', action: onLoadProject },
    { id: 'export-docx', label: 'Export as Word Document', hint: 'Export', action: onExport },
    { id: 'export-pdf', label: 'Export as PDF', action: onExportPdf },
    { id: 'regen-all', label: 'Regenerate All Captions (AI)', action: onRegenerateAll },
    { id: 'record', label: useAppStore.getState().isRecording ? 'Stop Recording' : 'Start Recording', action: onToggleRecord },
    { id: 'preview', label: 'Open Preview (slideshow)', action: () => setView('review') },
    {
      id: 'theme', label: 'Toggle Day / Night Mode', action: () => {
        const next = useAppStore.getState().theme === 'dark' ? 'light' : 'dark'
        useAppStore.setState({ theme: next })
        document.documentElement.dataset.theme = next
        window.sop.setConfig({ theme: next })
      },
    },
    { id: 'shortcuts', label: 'Show Keyboard Shortcuts', hint: '?', action: () => setShortcutsOpen(true) },
    { id: 'check-updates', label: 'Check for Updates', action: () => window.sop.checkForUpdates() },
    { id: 'undo', label: 'Undo', hint: 'Ctrl+Z', action: () => { if (!useAppStore.getState().isRecording) useAppStore.getState().undo() } },
    { id: 'redo', label: 'Redo', hint: 'Ctrl+Shift+Z', action: () => { if (!useAppStore.getState().isRecording) useAppStore.getState().redo() } },
    { id: 'add-title', label: 'Add Title Page at Start', action: () => onInsertStep(0, 'title') },
    ...steps.map((s, i) => ({
      id: `step-${i}`,
      label: `Go to: ${s.type === 'title' ? 'Title Page' : plainTextOf(s.caption) || s.type}`,
      hint: useAppStore.getState().stepNumberFor(i) || s.type,
      action: () => setCurrentIndex(i),
    })),
  ]

  if (view === 'review') return <ReviewPage />

  return (
    <div className="w-screen h-screen flex overflow-hidden p-4 gap-4">
      <Sidebar
        onNewProject={onNewProject}
        onSaveProject={onSaveProject}
        onLoadProject={onLoadProject}
        onInsertStep={onInsertStep}
        onToggleRecord={onToggleRecord}
        hotkeyWarning={hotkeyWarning}
      />
      <div className="flex-1 min-w-0 flex flex-col">
        {/* One flex row, all siblings: the status label is flex-1/truncate so it eats
            leftover space instead of the button groups -- long step names truncate with an
            ellipsis instead of shoving into or under the Select/Crop/Box/Blur/Export controls. */}
        <div className="flex items-center gap-3 px-4 py-3">
          <div className="flex-1 min-w-0 truncate text-sm text-text-mid flex items-center gap-2">
            <span className="truncate">{status}</span>
            {saveState === 'saving' && <span className="shrink-0 text-xs text-text-dim">Saving…</span>}
            {saveState === 'saved' && <span className="shrink-0 text-xs text-text-dim">✓ Saved</span>}
            {saveState === 'error' && <span className="shrink-0 text-xs text-danger">Save failed — check disk space</span>}
          </div>
          <button
            onClick={() => useAppStore.getState().undo()}
            disabled={undoStack.length === 0 || isRecording}
            title={
              isRecording ? 'Undo is disabled while recording'
                : undoStack.length ? `Undo: ${undoStack[undoStack.length - 1].label || 'last action'} (Ctrl+Z)`
                : 'Nothing to undo'
            }
            className="h-9 w-9 rounded-full bg-surface-2 hover:bg-surface-border disabled:opacity-30 text-sm transition-colors shrink-0"
          >
            ↶
          </button>
          <button
            onClick={() => useAppStore.getState().redo()}
            disabled={redoStack.length === 0 || isRecording}
            title={
              isRecording ? 'Redo is disabled while recording'
                : redoStack.length ? `Redo: ${redoStack[redoStack.length - 1].label || 'last undone action'} (Ctrl+Shift+Z)`
                : 'Nothing to redo'
            }
            className="h-9 w-9 rounded-full bg-surface-2 hover:bg-surface-border disabled:opacity-30 text-sm transition-colors shrink-0"
          >
            ↷
          </button>
          <button
            onClick={() => onInsertStep(0, 'title')}
            title="Add a title page at the very start"
            className="h-9 px-4 rounded-full bg-surface-2 hover:bg-surface-border text-sm transition-colors shrink-0"
          >
            📇 Title
          </button>
          <button
            onClick={onRegenerateAll}
            disabled={!!batchProgress || !steps.some((s) => s.type === 'image' && s.imgPath)}
            title="Regenerate every step's caption with AI, in order"
            className="h-9 px-4 rounded-full bg-surface-2 hover:bg-surface-border disabled:opacity-40 text-sm transition-colors shrink-0"
          >
            🪄 Regenerate All
          </button>
          <button
            onClick={() => setView('review')}
            disabled={steps.length === 0}
            className="h-9 px-4 rounded-full bg-surface-2 hover:bg-surface-border disabled:opacity-40 text-sm font-semibold transition-colors shrink-0"
            title="Play through steps like a slideshow"
          >
            ▶ Preview
          </button>
          <div className="relative shrink-0 flex" onMouseLeave={() => setExportMenuOpen(false)}>
            <button
              onClick={onExport}
              disabled={exporting}
              className="h-9 pl-4 pr-3 rounded-l-full bg-success hover:bg-[#248049] disabled:opacity-50 text-white text-sm font-semibold transition-colors"
            >
              {exporting ? 'Exporting…' : 'Export'}
            </button>
            <button
              onClick={() => setExportMenuOpen((o) => !o)}
              disabled={exporting}
              className="h-9 px-2 rounded-r-full bg-success hover:bg-[#248049] disabled:opacity-50 text-white text-xs border-l border-white/25 transition-colors"
              title="More export formats"
            >
              ▾
            </button>
            {exportMenuOpen && (
              <div className="absolute right-0 top-10 z-30 w-52 rounded-lg bg-surface-2 border border-surface-border shadow-2xl py-1 animate-fade-in">
                <button
                  onClick={() => { onExport(); setExportMenuOpen(false) }}
                  className="w-full text-left px-3 py-2 text-sm text-text-mid hover:bg-surface-1 hover:text-text-hi"
                >
                  Word Document (.docx)
                </button>
                <button
                  onClick={onExportPdf}
                  className="w-full text-left px-3 py-2 text-sm text-text-mid hover:bg-surface-1 hover:text-text-hi"
                >
                  PDF (.pdf)
                </button>
              </div>
            )}
          </div>
        </div>
        {/* Caption sits above the screenshot, matching the reference doc's own convention
            (sentence, then image) -- the annotation tools move below the canvas instead, out
            of the way of both the caption and the header row. */}
        <CaptionBar onRegenerate={onRegenerateCaption} onSpellCheck={onSpellCheck} busy={captionBusy} />
        {step?.type === 'title'
          ? <TitleSlide />
          : step?.type === 'code' || step?.type === 'note'
          ? <BlockEditor step={step} index={currentIndex} />
          : step && step.type !== 'image' ? <NonImagePreview step={step} /> : <CanvasEditor ref={editorRef} />}
        <Toolbar onDelete={onDelete} onToggleBorder={onToggleBorder} />
      </div>
      <SettingsPanel />
      <RecentProjectsPanel />
      <CommandPalette commands={commands} />
      <ShortcutsHelp open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
      <ToastHost />
      <ConfirmDialogHost />
      {batchProgress && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 bg-surface-1 border border-surface-border rounded-full pl-5 pr-3 py-2.5 shadow-2xl flex items-center gap-3 animate-fade-in">
          <span className="text-sm text-text-hi whitespace-nowrap">Regenerating captions… {batchProgress.done}/{batchProgress.total}</span>
          <div className="w-28 h-1.5 rounded-full bg-surface-2 overflow-hidden shrink-0">
            <div className="h-full bg-accent transition-all" style={{ width: `${(batchProgress.done / batchProgress.total) * 100}%` }} />
          </div>
          <button onClick={onCancelBatch} className="text-xs text-danger hover:underline shrink-0">Cancel</button>
        </div>
      )}
      {updateInfo && (
        <div className="fixed bottom-6 left-6 z-50 bg-surface-1 border border-surface-border rounded-2xl px-4 py-3 shadow-2xl flex items-center gap-3 animate-fade-in">
          {updateInfo.status === 'available' && (
            <>
              <span className="text-sm text-text-hi">Update {updateInfo.version} is available</span>
              <button onClick={onDownloadUpdate} className="h-8 px-3 rounded-full bg-accent hover:bg-accent-hover text-white text-sm font-medium transition-colors">Download</button>
              <button onClick={() => setUpdateInfo(null)} className="text-text-dim hover:text-text-hi text-sm">✕</button>
            </>
          )}
          {updateInfo.status === 'downloading' && (
            <>
              <span className="text-sm text-text-hi whitespace-nowrap">Downloading update… {Math.round(updateInfo.percent || 0)}%</span>
              <div className="w-24 h-1.5 rounded-full bg-surface-2 overflow-hidden shrink-0">
                <div className="h-full bg-accent transition-all" style={{ width: `${updateInfo.percent || 0}%` }} />
              </div>
            </>
          )}
          {updateInfo.status === 'ready' && (
            <>
              <span className="text-sm text-text-hi">Update downloaded — restart to install</span>
              <button onClick={onInstallUpdate} className="h-8 px-3 rounded-full bg-accent hover:bg-accent-hover text-white text-sm font-medium transition-colors">Restart Now</button>
              <button onClick={() => setUpdateInfo(null)} className="text-text-dim hover:text-text-hi text-sm">Later</button>
            </>
          )}
        </div>
      )}
      {headerDialog && (
        <HeaderTitleDialog
          onClose={() => setHeaderDialog(null)}
          onSubmit={(title) => {
            insertStep(headerDialog.index, { type: 'header', caption: title })
            setHeaderDialog(null)
          }}
        />
      )}
      {sourcePickerOpen && (
        <SourcePickerDialog
          onConfirm={onSourceConfirmed}
          onCancel={() => setSourcePickerOpen(false)}
        />
      )}
    </div>
  )
}
