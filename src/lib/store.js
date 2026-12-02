import { create } from 'zustand'

const defaultMeta = { less: 'Lesson 01', demo: 'Demo 01', title: 'Title', obj: '', tool: '', pre: 'None' }

// Shared by stepNumberFor (reads live store state) and reorderStep (needs to compute a label
// against both the pre- and post-move arrays, neither of which is "the" current store state
// at the moment it's called) -- pulled out so both stay in sync with one numbering rule.
function numberFor(steps, index) {
  let mc = 0, sc = 0
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i]
    if (s.type === 'header') { mc += 1; sc = 0 }
    else if (s.type === 'image') sc += 1
    if (i === index) {
      if (s.type === 'header') return `${mc}`
      if (s.type === 'image') return `${mc}.${sc}`
      return ''
    }
  }
  return ''
}

// Keep the current selection across an undo/redo when possible -- e.g. a step got deleted by
// the action being undone/redone, the old index may now point past the end or at a different
// step; clamp to the nearest valid index instead of always dropping back to "nothing selected".
function clampIndex(index, steps) {
  if (!steps.length) return -1
  if (index < 0) return index // no selection before -> no selection after (e.g. Title Page view)
  return Math.min(index, steps.length - 1)
}

export const useAppStore = create((set, get) => ({
  projectPath: null,
  screenshotsDir: null,
  meta: defaultMeta,
  steps: [],
  currentIndex: -1,
  tool: 'select',
  selectedAnnotationIndex: null,
  status: 'Ready',
  isRecording: false,
  // {sourceId, type, displayId, region} chosen in SourcePickerDialog when Record was clicked --
  // scopes every screenshot for the rest of this recording session. Null outside a session, so
  // hotkey captures taken without recording keep the old cursor-nearest-display auto-pick.
  recordingSource: null,
  theme: 'light',
  view: 'editor', // 'editor' | 'review'
  history: [], // reorder log: [{ id, at, message }], most recent first
  // OCR clipboard: every successful OCR read gets appended here so it isn't lost once its popup
  // is closed -- a scratchpad for the current session, not project data, so it's deliberately
  // NOT included in setProject/saveProject and resets on reload.
  ocrHistory: [], // [{ id, text, at }], most recent first
  // Permanent, order-of-capture ID for each screenshot -- independent of its position in
  // `steps`, so it survives being reordered. Assigned once, the moment an image step gets a
  // real file (live capture or a manual attach), never reused or reassigned.
  nextShotSeq: 1,

  // Undo/redo over {steps, meta}. Deliberately NOT auto-snapshotted inside every mutator below
  // -- steps/meta both get touched by high-frequency events (a keystroke per character, a
  // mousemove per drag pixel), and snapshotting on every one of those would make the stack
  // useless (50 undos = 50 characters) and balloon memory. Callers snapshot explicitly, once,
  // at the START of a user action (a click, a drag's pointerdown, a field's focus) via
  // pushUndoSnapshot() -- see CaptionBar/CanvasEditor/Sidebar/App.jsx call sites.
  undoStack: [],
  redoStack: [],

  // Lightweight, no-infrastructure toast/confirm system so the app never has to drop into a
  // native browser-chrome alert()/confirm() box -- every message/prompt renders as our own UI
  // instead (see src/lib/ui.js for the toast()/showConfirm() helpers components actually call).
  toasts: [], // [{ id, message, type: 'error'|'info'|'success' }]
  confirmRequest: null, // { message, confirmLabel, cancelLabel, danger, resolve } | null

  setStatus: (status) => set({ status }),
  setTool: (tool) => set({ tool }),
  setSelectedAnnotationIndex: (i) => set({ selectedAnnotationIndex: i }),
  setTheme: (theme) => set({ theme }),
  setView: (view) => set({ view }),

  pushToast: (message, type = 'error') => set((s) => ({
    toasts: [...s.toasts, { id: `${Date.now()}-${Math.random()}`, message, type }],
  })),
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

  requestConfirm: ({ message, confirmLabel, cancelLabel, danger }) => new Promise((resolve) => {
    set({ confirmRequest: { message, confirmLabel: confirmLabel || 'Confirm', cancelLabel: cancelLabel || 'Cancel', danger: !!danger, resolve } })
  }),
  resolveConfirm: (result) => set((s) => {
    s.confirmRequest?.resolve(result)
    return { confirmRequest: null }
  }),

  setProject: ({ projectPath, screenshotsDir, meta, steps, nextShotSeq, history }) =>
    set({
      projectPath, screenshotsDir, meta: { ...defaultMeta, ...meta }, steps,
      currentIndex: steps.length ? 0 : -1, nextShotSeq: nextShotSeq || 1,
      undoStack: [], redoStack: [], // undo/redo don't carry across projects, but reorder history does
      history: Array.isArray(history) ? history : [],
    }),

  // `label` is a short, human description of the action about to happen ("crop image", "move
  // annotation", ...) -- shown as the Undo/Redo button's tooltip, so "Undo" names the actual
  // thing it'll revert instead of being a mystery button.
  pushUndoSnapshot: (label) => set((s) => ({
    undoStack: [...s.undoStack, { steps: s.steps, meta: s.meta, label }].slice(-50),
    redoStack: [],
  })),

  undo: () => set((s) => {
    if (!s.undoStack.length) return {}
    const prev = s.undoStack[s.undoStack.length - 1]
    return {
      steps: prev.steps, meta: prev.meta,
      undoStack: s.undoStack.slice(0, -1),
      redoStack: [...s.redoStack, { steps: s.steps, meta: s.meta, label: prev.label }].slice(-50),
      // Stay on the same step across an undo/redo when it still exists in the restored array --
      // snapping back to "nothing selected" every single undo was jarring, especially for a
      // multi-step undo chain (Ctrl+Z held down kept blanking the editor between each step).
      currentIndex: clampIndex(s.currentIndex, prev.steps),
      selectedAnnotationIndex: null,
    }
  }),

  redo: () => set((s) => {
    if (!s.redoStack.length) return {}
    const next = s.redoStack[s.redoStack.length - 1]
    return {
      steps: next.steps, meta: next.meta,
      redoStack: s.redoStack.slice(0, -1),
      undoStack: [...s.undoStack, { steps: s.steps, meta: s.meta, label: next.label }].slice(-50),
      currentIndex: clampIndex(s.currentIndex, next.steps),
      selectedAnnotationIndex: null,
    }
  }),

  // Reserves and returns the next stable screenshot number, for whoever is about to attach a
  // real image to a step (doCapture, or CanvasEditor's manual attach).
  takeShotSeq: () => {
    const n = get().nextShotSeq
    set({ nextShotSeq: n + 1 })
    return n
  },

  updateMeta: (partial) => set((s) => ({ meta: { ...s.meta, ...partial } })),

  addStep: (step) => set((s) => ({ steps: [...s.steps, step], currentIndex: s.steps.length })),

  insertStep: (index, step) => set((s) => {
    const steps = [...s.steps]
    steps.splice(index, 0, step)
    return { steps, currentIndex: index }
  }),

  updateStep: (index, partial) => set((s) => {
    const steps = s.steps.slice()
    steps[index] = { ...steps[index], ...partial }
    return { steps }
  }),

  deleteStep: (index) => set((s) => {
    const steps = s.steps.slice()
    steps.splice(index, 1)
    return { steps, currentIndex: -1, selectedAnnotationIndex: null }
  }),

  setCurrentIndex: (i) => set({ currentIndex: i, selectedAnnotationIndex: null }),

  setAnnotations: (index, annotations) => set((s) => {
    const steps = s.steps.slice()
    steps[index] = { ...steps[index], annotations }
    return { steps }
  }),

  // Drag-and-drop reorder. Positional labels alone ("2.2 -> 1.1") drift in meaning as soon as
  // a second move happens, since they're recomputed from wherever things sit at that instant
  // -- there's no way to trace "the same screenshot" across several reorders from those labels
  // alone. Tagging the entry with the screenshot's permanent shotSeq (assigned once, at
  // capture, never reassigned) gives a stable anchor: "Screenshot #3" always means the same
  // physical screenshot no matter how many times its positional label has since changed.
  reorderStep: (from, to) => set((s) => {
    if (from === to || from < 0 || to < 0 || from >= s.steps.length) return {}
    const steps = s.steps.slice()
    const beforeLabel = numberFor(steps, from)
    const moved = steps[from]
    const [item] = steps.splice(from, 1)
    const insertAt = from < to ? to - 1 : to
    steps.splice(insertAt, 0, item)
    const afterLabel = numberFor(steps, insertAt)
    const label = (l) => l || (moved.type === 'header' ? 'Section' : moved.type === 'note' ? 'Note' : moved.type === 'code' ? 'Code' : 'Step')
    const idTag = moved.type === 'image' && moved.shotSeq ? `Screenshot #${moved.shotSeq}: ` : ''
    const entry = { id: `${Date.now()}-${Math.random()}`, at: Date.now(), message: `${idTag}${label(beforeLabel)} → ${label(afterLabel)}` }
    return { steps, currentIndex: insertAt, selectedAnnotationIndex: null, history: [entry, ...s.history].slice(0, 100) }
  }),

  pushOcrHistory: (text) => set((s) => ({
    ocrHistory: [{ id: `${Date.now()}-${Math.random()}`, text, at: Date.now() }, ...s.ocrHistory].slice(0, 50),
  })),
  removeOcrHistory: (id) => set((s) => ({ ocrHistory: s.ocrHistory.filter((h) => h.id !== id) })),
  clearOcrHistory: () => set({ ocrHistory: [] }),

  getCurrentStep: () => {
    const { steps, currentIndex } = get()
    return currentIndex >= 0 ? steps[currentIndex] : null
  },

  // "Step N" / "N.M" numbering, matching the reference document's numbering scheme
  stepNumberFor: (index) => numberFor(get().steps, index),
}))
