import { useEffect, useRef, useState } from 'react'
import { useAppStore } from '../lib/store.js'

const TOOLS = [
  ['select', '↖ Select'],
  ['crop', '✂ Crop'],
  ['box', '⬜ Box'],
  ['blur', '💧 Blur'],
  ['ocr', '🔤 OCR'],
]

// Every successful OCR read (CanvasEditor's 🔤 OCR tool) gets appended to a running clipboard in
// the store, so text isn't lost once its popup is closed -- this button lives in the toolbar
// (a sibling of CanvasEditor, not inside it) specifically so it's never subject to that
// container's own pointer-capture handling.
function OcrClipboard() {
  const ocrHistory = useAppStore((s) => s.ocrHistory)
  const removeOcrHistory = useAppStore((s) => s.removeOcrHistory)
  const clearOcrHistory = useAppStore((s) => s.clearOcrHistory)
  const [open, setOpen] = useState(false)
  const rootRef = useRef(null)

  useEffect(() => {
    if (!open) return
    function onOutsidePointerDown(e) {
      if (!rootRef.current?.contains(e.target)) setOpen(false)
    }
    function onEscape(e) { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', onOutsidePointerDown)
    window.addEventListener('keydown', onEscape)
    return () => {
      document.removeEventListener('pointerdown', onOutsidePointerDown)
      window.removeEventListener('keydown', onEscape)
    }
  }, [open])

  return (
    <div ref={rootRef} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        title="OCR clipboard -- every piece of text read off a screenshot this session"
        className={`h-8 px-3 rounded-lg text-sm font-medium whitespace-nowrap transition-colors relative ${
          open ? 'bg-accent text-white' : 'text-text-mid hover:bg-surface-1'
        }`}
      >
        📋
        {ocrHistory.length > 0 && (
          <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-0.5 rounded-full bg-danger text-white text-[9px] font-semibold leading-4 text-center shadow">
            {ocrHistory.length}
          </span>
        )}
      </button>
      {open && (
        <div
          className="absolute bottom-full mb-2 right-0 z-30 w-80 max-h-96 overflow-y-auto rounded-xl bg-surface-2 border border-surface-border shadow-2xl py-2 animate-fade-in"
          onMouseLeave={() => setOpen(false)}
        >
          <div className="px-3 pb-1.5 flex items-center justify-between">
            <span className="text-xs font-semibold text-text-dim uppercase tracking-wide">OCR Clipboard</span>
            {ocrHistory.length > 0 && (
              <button onClick={clearOcrHistory} className="text-xs text-danger hover:underline">Clear all</button>
            )}
          </div>
          {ocrHistory.length === 0 ? (
            <div className="px-3 py-2 text-sm text-text-dim">No OCR text yet. Use the 🔤 OCR tool to read text off a screenshot.</div>
          ) : (
            ocrHistory.map((h) => (
              <div key={h.id} className="px-3 py-1.5 border-t border-surface-border/50 first:border-t-0">
                <div className="text-sm text-text-hi whitespace-pre-wrap break-words">{h.text}</div>
                <div className="flex items-center justify-between mt-1">
                  <button onClick={() => navigator.clipboard.writeText(h.text)} className="text-xs text-accent hover:underline">📋 Copy</button>
                  <button onClick={() => removeOcrHistory(h.id)} className="text-xs text-text-dim hover:text-danger">Remove</button>
                </div>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  )
}

// Just the tool-group pill -- the step-name status label lives in App.jsx's header row now,
// as a flex-1/truncate sibling, so a long step name can never overlap or get squeezed by these
// buttons (that overlap was the actual bug: this used to render both in one un-stretched div).
export default function Toolbar({ onDelete, onToggleBorder }) {
  const tool = useAppStore((s) => s.tool)
  const setTool = useAppStore((s) => s.setTool)
  const currentIndex = useAppStore((s) => s.currentIndex)
  const steps = useAppStore((s) => s.steps)
  const step = currentIndex >= 0 ? steps[currentIndex] : null
  const isImage = step?.type === 'image'

  if (!isImage) return null

  return (
    <div className="shrink-0 flex justify-center px-4 pb-4">
      <div className="flex items-center gap-1 bg-surface-1 border border-surface-border rounded-2xl p-1 shadow-[var(--shadow-card)]">
        {TOOLS.map(([id, label]) => (
          <button
            key={id}
            onClick={() => setTool(tool === id ? 'select' : id)}
            className={`h-8 px-3 rounded-lg text-sm font-medium whitespace-nowrap transition-colors ${
              tool === id ? 'bg-accent text-white' : 'text-text-mid hover:bg-surface-1'
            }`}
          >
            {label}
          </button>
        ))}
        <OcrClipboard />
        <label className="flex items-center gap-1.5 px-2 text-sm text-text-mid select-none cursor-pointer whitespace-nowrap">
          <input type="checkbox" checked={!!step?.border} onChange={onToggleBorder} className="accent-accent" />
          Border
        </label>
        <button
          onClick={onDelete}
          className="h-8 px-3 rounded-lg text-sm font-medium text-danger hover:bg-danger/10 whitespace-nowrap transition-colors"
        >
          🗑 Delete
        </button>
      </div>
    </div>
  )
}
