import { useEffect, useRef } from 'react'
import { useAppStore } from '../lib/store.js'
import { sanitizeCaptionHtml, sanitizeEditableHtml } from '../lib/richCaption.js'

const FONTS = ['Calibri', 'Arial', 'Times New Roman', 'Courier New', 'Verdana']

// Real bold/underline/italic/font/color -- not the old "type **bold** and hope the exporter
// notices" markdown. This is a small contentEditable box (single line only; Enter is
// swallowed) whose live DOM is read through sanitizeEditableHtml() on every edit, so what's
// stored is always our own controlled <b>/<u>/<i>/<span> vocabulary, never Chromium's raw
// execCommand output. No background-color control by design -- text color and font only.
export default function CaptionBar({ onRegenerate, onSpellCheck, busy }) {
  const currentIndex = useAppStore((s) => s.currentIndex)
  const steps = useAppStore((s) => s.steps)
  const updateStep = useAppStore((s) => s.updateStep)
  const step = currentIndex >= 0 ? steps[currentIndex] : null

  const editorRef = useRef(null)
  const lastSyncedRef = useRef(null)
  const savedRangeRef = useRef(null)

  useEffect(() => {
    document.execCommand('styleWithCSS', false, false)
  }, [])

  // Switching steps: always resync, no matter what had focus.
  useEffect(() => {
    if (!editorRef.current) return
    const html = sanitizeCaptionHtml(step?.caption || '')
    editorRef.current.innerHTML = html
    lastSyncedRef.current = html
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentIndex])

  // External update to the SAME step (AI Caption / Spell Check finishing) while this box isn't
  // focused -- resync so the new text actually shows up. Skipped while focused so it never
  // stomps on what the user is mid-typing.
  useEffect(() => {
    if (!editorRef.current) return
    const html = sanitizeCaptionHtml(step?.caption || '')
    if (html !== lastSyncedRef.current && document.activeElement !== editorRef.current) {
      editorRef.current.innerHTML = html
      lastSyncedRef.current = html
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step?.caption])

  // The title slide edits meta fields directly, not a caption; Code/Note steps are now fully
  // edited in their own multi-line BlockEditor instead of this single-line bar.
  if (!step || step.type === 'title' || step.type === 'code' || step.type === 'note') return null

  function onInput() {
    const clean = sanitizeEditableHtml(editorRef.current)
    lastSyncedRef.current = clean
    updateStep(currentIndex, { caption: clean })
  }

  function onKeyDown(e) {
    if (e.key === 'Enter') e.preventDefault() // single-line box
  }

  // Font/color pickers are native controls -- focusing them steals the text selection out of
  // the contentEditable, so execCommand would have nothing to apply to. Save the selection on
  // blur, restore it right before running the command.
  // One snapshot per "click in and start typing" session, not per keystroke -- focus only
  // fires once per session, which is naturally the right undo granularity here.
  function onEditorFocus() {
    useAppStore.getState().pushUndoSnapshot('edit caption')
  }

  function onEditorBlur() {
    const sel = window.getSelection()
    if (sel && sel.rangeCount > 0 && editorRef.current?.contains(sel.anchorNode)) {
      savedRangeRef.current = sel.getRangeAt(0).cloneRange()
    }
  }

  function restoreSelection() {
    editorRef.current?.focus()
    const sel = window.getSelection()
    if (savedRangeRef.current) {
      sel.removeAllRanges()
      sel.addRange(savedRangeRef.current)
    }
  }

  function toggle(cmd) {
    editorRef.current?.focus()
    document.execCommand(cmd)
    onInput()
  }

  function applyFont(e) {
    restoreSelection()
    document.execCommand('fontName', false, e.target.value)
    onInput()
  }

  function applyColor(e) {
    restoreSelection()
    document.execCommand('foreColor', false, e.target.value)
    onInput()
  }

  return (
    <div className="shrink-0 mx-4 mb-4 app-card p-3">
      <div className="flex items-center gap-2 mb-2">
        <button
          onClick={onRegenerate}
          disabled={!!busy}
          className="h-8 px-3 rounded-full bg-accent text-white text-sm font-medium hover:bg-accent-hover disabled:opacity-50 transition-colors"
        >
          {busy === 'caption' ? '✨ Generating…' : '✨ AI Caption'}
        </button>
        <button
          onClick={onSpellCheck}
          disabled={!!busy}
          className="h-8 px-3 rounded-full bg-surface-2 text-sm hover:bg-surface-border disabled:opacity-50 transition-colors"
        >
          {busy === 'spell' ? 'Checking…' : 'abc Spell Check'}
        </button>
        <div className="w-px h-5 bg-surface-border mx-1" />
        <button onMouseDown={(e) => e.preventDefault()} onClick={() => toggle('bold')} title="Bold" className="w-8 h-8 rounded-lg bg-surface-2 hover:bg-surface-border text-sm font-bold transition-colors">B</button>
        <button onMouseDown={(e) => e.preventDefault()} onClick={() => toggle('underline')} title="Underline" className="w-8 h-8 rounded-lg bg-surface-2 hover:bg-surface-border text-sm underline transition-colors">U</button>
        <button onMouseDown={(e) => e.preventDefault()} onClick={() => toggle('italic')} title="Italic" className="w-8 h-8 rounded-lg bg-surface-2 hover:bg-surface-border text-sm italic transition-colors">I</button>
        <select
          onFocus={onEditorBlur}
          onChange={applyFont}
          defaultValue=""
          title="Font"
          className="h-8 px-2 rounded-lg bg-surface-2 hover:bg-surface-border text-xs text-text-mid transition-colors focus:outline-none"
        >
          <option value="" disabled>Font…</option>
          {FONTS.map((f) => <option key={f} value={f}>{f}</option>)}
        </select>
        <input
          type="color"
          onFocus={onEditorBlur}
          onChange={applyColor}
          title="Text color"
          defaultValue="#404040"
          className="w-8 h-8 rounded-lg bg-surface-2 border border-surface-border cursor-pointer"
        />
      </div>
      <div
        ref={editorRef}
        contentEditable
        suppressContentEditableWarning
        onInput={onInput}
        onKeyDown={onKeyDown}
        onFocus={onEditorFocus}
        onBlur={onEditorBlur}
        data-placeholder='Describe this step, e.g. Click "Download"'
        className="caption-editable w-full min-h-[2.5rem] rounded-xl bg-surface-2 border border-surface-border px-3 py-2.5 text-sm focus:outline-none focus:border-accent transition-colors"
      />
      <style>{`
        .caption-editable:empty:before { content: attr(data-placeholder); color: var(--color-text-dim); }
      `}</style>
    </div>
  )
}
