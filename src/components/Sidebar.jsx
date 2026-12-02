import { useEffect, useRef, useState } from 'react'
import { useAppStore } from '../lib/store.js'
import { fileUrl } from '../lib/fileUrl.js'
import { plainTextOf } from '../lib/richCaption.js'

// Small corner badge with the screenshot's permanent capture number -- lets a user match a
// thumbnail up with a "Screenshot #N" entry in the reorder history at a glance.
function Thumb({ path, shotSeq, version }) {
  const rootRef = useRef(null)
  const [visible, setVisible] = useState(false)
  const [src, setSrc] = useState(null)

  useEffect(() => {
    setVisible(false)
    setSrc(null)
    if (!path || !rootRef.current) return
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) { setVisible(true); observer.disconnect() }
    }, { rootMargin: '250px' })
    observer.observe(rootRef.current)
    return () => observer.disconnect()
  }, [path, version])

  useEffect(() => {
    if (!visible || !path) return
    let alive = true
    fileUrl(path, { thumbnail: true }).then((u) => alive && setSrc(u))
    return () => { alive = false }
  }, [path, visible, version])

  const badge = shotSeq != null && (
    <span className="absolute -top-1 -left-1 min-w-[16px] h-4 px-0.5 rounded-full bg-accent text-white text-[9px] font-semibold leading-4 text-center shadow">
      {shotSeq}
    </span>
  )

  if (!path) {
    return (
      <div ref={rootRef} className="relative shrink-0">
        <div className="w-16 h-11 rounded-md bg-surface-2 border border-dashed border-surface-border flex items-center justify-center text-text-dim text-xs">
          🖼
        </div>
        {badge}
      </div>
    )
  }
  if (!src) return <div ref={rootRef} className="w-16 h-11 rounded-md bg-surface-2 shrink-0" />
  return (
    <div ref={rootRef} className="relative shrink-0">
      <img
        src={src}
        alt=""
        className="w-16 h-11 rounded-md object-cover border border-surface-border"
      />
      {badge}
    </div>
  )
}

// Doubles as the drop target for reordering: dragging a step over the gap between two rows
// (or above the first / below the last) previews exactly where it will land, matching the
// same insertion points already used for adding new steps.
function InsertZone({ index, onInsert, dragActive, isOver, onZoneDragOver, onZoneDragLeave, onZoneDrop }) {
  const [open, setOpen] = useState(false)
  return (
    <div
      className={`relative group ${dragActive ? 'h-3' : 'h-2'}`}
      onDragOver={dragActive ? (e) => { e.preventDefault(); onZoneDragOver(index) } : undefined}
      onDragLeave={dragActive ? onZoneDragLeave : undefined}
      onDrop={dragActive ? (e) => { e.preventDefault(); onZoneDrop(index) } : undefined}
    >
      {dragActive && isOver && (
        <div className="absolute inset-x-1 top-1/2 -translate-y-1/2 h-[3px] bg-accent rounded-full pointer-events-none" />
      )}
      <button
        onClick={() => setOpen((o) => !o)}
        className="absolute inset-x-0 h-2 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
      >
        <span className="w-full h-[2px] bg-accent rounded-full relative">
          <span className="absolute left-1/2 -translate-x-1/2 -top-2 w-4 h-4 rounded-full bg-accent text-white text-xs leading-4 text-center">+</span>
        </span>
      </button>
      {open && (
        <div
          className="absolute left-6 top-2 z-20 w-44 rounded-lg bg-surface-2 border border-surface-border shadow-xl py-1 animate-fade-in"
          onMouseLeave={() => setOpen(false)}
        >
          {[
            ['Title Page', 'title'],
            ['Section Header', 'header'],
            ['Sub-Step', 'image'],
            ['Note', 'note'],
            ['Code Block', 'code'],
          ].map(([label, kind]) => (
            <button
              key={kind}
              onClick={() => { onInsert(index, kind); setOpen(false) }}
              className="w-full text-left px-3 py-1.5 text-sm text-text-mid hover:bg-surface-1 hover:text-text-hi"
            >
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function timeAgo(ts) {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000))
  if (s < 5) return 'just now'
  if (s < 60) return `${s}s ago`
  const m = Math.round(s / 60)
  if (m < 60) return `${m}m ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h}h ago`
  return `${Math.round(h / 24)}d ago`
}

function HistoryPanel() {
  const history = useAppStore((s) => s.history)
  const [open, setOpen] = useState(false)
  return (
    <div className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        title="Reorder history"
        className="w-7 h-7 rounded-full bg-surface-2 hover:bg-surface-border flex items-center justify-center text-xs transition-colors"
      >
        🕐
      </button>
      {open && (
        <div
          className="absolute left-0 top-9 z-30 w-72 max-h-80 overflow-y-auto rounded-xl bg-surface-2 border border-surface-border shadow-2xl py-2 animate-fade-in"
          onMouseLeave={() => setOpen(false)}
        >
          <div className="px-3 pb-1.5 text-xs font-semibold text-text-dim uppercase tracking-wide">Reorder History</div>
          {history.length === 0 ? (
            <div className="px-3 py-2 text-sm text-text-dim">No moves yet. Drag a step to reorder it.</div>
          ) : (
            history.map((h) => (
              <div key={h.id} className="px-3 py-1.5 flex items-center justify-between gap-2">
                <span className="text-sm text-text-hi truncate">{h.message}</span>
                <span className="text-xs text-text-dim shrink-0">{timeAgo(h.at)}</span>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  )
}

export default function Sidebar({ onNewProject, onSaveProject, onLoadProject, onInsertStep, onToggleRecord, hotkeyWarning }) {
  const steps = useAppStore((s) => s.steps)
  const currentIndex = useAppStore((s) => s.currentIndex)
  const setCurrentIndex = useAppStore((s) => s.setCurrentIndex)
  const deleteStep = useAppStore((s) => s.deleteStep)
  const reorderStep = useAppStore((s) => s.reorderStep)
  const stepNumberFor = useAppStore((s) => s.stepNumberFor)
  const isRecording = useAppStore((s) => s.isRecording)

  const [dragIndex, setDragIndex] = useState(null)
  const [overIndex, setOverIndex] = useState(null)
  const [flippedIndex, setFlippedIndex] = useState(null) // which image-step row is showing its full caption
  const [search, setSearch] = useState('') // filters the step list below by its visible text

  function captionTextOf(s) {
    if (s.type === 'title') return 'title page'
    if (s.type === 'code') return `code ${s.caption || ''}`
    if (s.type === 'note') return `note ${s.caption || ''}`
    return plainTextOf(s.caption)
  }
  const query = search.trim().toLowerCase()
  const matchesSearch = (s) => !query || captionTextOf(s).toLowerCase().includes(query)

  function endDrag() { setDragIndex(null); setOverIndex(null) }
  function onZoneDrop(dropIndex) {
    if (dragIndex != null) {
      useAppStore.getState().pushUndoSnapshot('reorder step')
      reorderStep(dragIndex, dropIndex)
    }
    endDrag()
  }

  return (
    <div className="w-72 shrink-0 h-full flex flex-col app-card overflow-hidden">
      {/* Dots + title share one row (was two) so the step list below gets more room -- that's
          the actual space long captions were getting cramped out of. */}
      <div className="px-4 pt-3 pb-2.5">
        <div className="flex items-center justify-between mb-2.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex items-center gap-1.5 shrink-0">
              <div className="w-2.5 h-2.5 rounded-full bg-[#ff5f57]" />
              <div className="w-2.5 h-2.5 rounded-full bg-[#febc2e]" />
              <div className="w-2.5 h-2.5 rounded-full bg-[#28c840]" />
            </div>
            <h1 className="text-base font-semibold tracking-tight truncate">SOP Studio</h1>
          </div>
          <HistoryPanel />
        </div>
        <div className="flex gap-2">
          <button onClick={onNewProject} className="flex-1 rounded-lg bg-surface-2 hover:bg-surface-border text-sm py-2 transition-colors">New</button>
          <button onClick={onSaveProject} className="flex-1 rounded-lg bg-surface-2 hover:bg-surface-border text-sm py-2 transition-colors">Save</button>
          <button onClick={onLoadProject} className="flex-1 rounded-lg bg-surface-2 hover:bg-surface-border text-sm py-2 transition-colors">Load</button>
        </div>
      </div>

      {steps.length > 0 && (
        <div className="px-4 pb-2.5">
          <div className="relative">
            <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-text-dim text-xs pointer-events-none">⌕</span>
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search steps…"
              className="w-full rounded-lg bg-surface-2 border border-transparent focus:border-accent focus:outline-none text-sm pl-7 pr-7 py-1.5 placeholder:text-text-dim transition-colors"
            />
            {search && (
              <button
                onClick={() => setSearch('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-text-dim hover:text-text-hi text-xs"
                title="Clear search"
              >
                ✕
              </button>
            )}
          </div>
        </div>
      )}

      <div className="flex-1 overflow-y-auto px-3">
        <InsertZone
          index={0} onInsert={onInsertStep}
          dragActive={dragIndex != null} isOver={overIndex === 0}
          onZoneDragOver={setOverIndex} onZoneDragLeave={() => setOverIndex(null)} onZoneDrop={onZoneDrop}
        />
        {steps.map((s, i) => {
          if (!matchesSearch(s)) return null
          const active = i === currentIndex
          const num = stepNumberFor(i)
          const flipped = flippedIndex === i
          return (
            <div key={i}>
              <div className={s.type === 'image' ? '[perspective:1000px]' : ''}>
                <div
                  draggable
                  onDragStart={(e) => { setDragIndex(i); e.dataTransfer.effectAllowed = 'move' }}
                  onDragEnd={endDrag}
                  onClick={() => setCurrentIndex(i)}
                  className={`relative [transform-style:preserve-3d] transition-transform duration-500 group flex items-center gap-2.5 rounded-lg px-2.5 py-2 mb-0.5 cursor-grab active:cursor-grabbing border ${
                    active ? 'bg-accent/15 border-accent' : 'bg-transparent border-transparent hover:bg-surface-2'
                  } ${dragIndex === i ? 'opacity-40' : ''} ${flipped ? '[transform:rotateY(180deg)]' : ''}`}
                >
                  {/* front */}
                  <div className="[backface-visibility:hidden] flex items-center gap-2.5 flex-1 min-w-0">
                    <span className="text-text-dim text-xs opacity-0 group-hover:opacity-100 transition-opacity">⠿</span>
                    {s.type === 'title' && (
                      <div className="flex-1 text-sm font-semibold text-text-hi truncate">📇 Title Page</div>
                    )}
                    {s.type === 'header' && (
                      <div className="flex-1 text-sm font-semibold text-accent truncate">{num}: {s.caption}</div>
                    )}
                    {s.type === 'code' && <div className="flex-1 text-xs font-mono text-text-mid truncate">{'</>'} Code</div>}
                    {s.type === 'note' && <div className="flex-1 text-xs text-text-dim truncate">📝 {s.caption}</div>}
                    {s.type === 'image' && (
                      <>
                        <Thumb path={s.imgPath} shotSeq={s.shotSeq} version={s.version} />
                        <div className="flex-1 min-w-0 text-sm text-text-mid truncate">
                          <span className="text-text-dim mr-1">{num}</span>{plainTextOf(s.caption)}
                        </div>
                      </>
                    )}
                  </div>
                  {s.type === 'image' && (
                    <button
                      onClick={(e) => { e.stopPropagation(); setFlippedIndex(flipped ? null : i) }}
                      title="Flip to read the full caption"
                      className="[backface-visibility:hidden] shrink-0 opacity-0 group-hover:opacity-100 text-text-dim hover:text-accent text-xs px-1 transition-opacity"
                    >
                      ⤾
                    </button>
                  )}
                  <button
                    onClick={(e) => { e.stopPropagation(); useAppStore.getState().pushUndoSnapshot('delete step'); deleteStep(i) }}
                    className="[backface-visibility:hidden] shrink-0 opacity-0 group-hover:opacity-100 text-text-dim hover:text-danger text-sm px-1 transition-opacity"
                  >
                    ✕
                  </button>
                  {/* back: the full sentence, no thumbnail, click anywhere to flip back */}
                  {s.type === 'image' && (
                    <div
                      onClick={(e) => { e.stopPropagation(); setFlippedIndex(null) }}
                      className="absolute inset-0 [backface-visibility:hidden] [transform:rotateY(180deg)] rounded-lg bg-surface-2 border border-accent/50 px-3 py-2 flex items-center cursor-pointer"
                    >
                      <div className="text-xs text-text-hi leading-snug">
                        <span className="text-text-dim mr-1">{num}</span>{plainTextOf(s.caption)}
                      </div>
                    </div>
                  )}
                </div>
              </div>
              <InsertZone
                index={i + 1} onInsert={onInsertStep}
                dragActive={dragIndex != null} isOver={overIndex === i + 1}
                onZoneDragOver={setOverIndex} onZoneDragLeave={() => setOverIndex(null)} onZoneDrop={onZoneDrop}
              />
            </div>
          )
        })}
        {steps.length > 0 && query && !steps.some(matchesSearch) && (
          <div className="text-center text-text-dim text-sm mt-10 px-4">
            No steps match "{search.trim()}".
          </div>
        )}
        {steps.length === 0 && (
          <div className="flex flex-col items-center text-center px-6 mt-12">
            <div className="w-16 h-16 rounded-2xl bg-accent-soft flex items-center justify-center mb-4">
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                <rect x="3" y="6" width="18" height="14" rx="2.5" stroke="var(--color-accent)" strokeWidth="1.6" />
                <path d="M8 6l1.4-2.2a1 1 0 0 1 .84-.46h3.52a1 1 0 0 1 .84.46L16 6" stroke="var(--color-accent)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                <circle cx="12" cy="13" r="3.4" stroke="var(--color-accent)" strokeWidth="1.6" />
              </svg>
            </div>
            <div className="text-sm font-semibold text-text-hi mb-1">Nothing here yet</div>
            <div className="text-xs text-text-dim leading-relaxed mb-4">
              Start a project, then click Record (or press your capture hotkey) to turn clicking through a task into finished steps.
            </div>
            <button onClick={onNewProject} className="h-8 px-4 rounded-full bg-accent hover:bg-accent-hover text-white text-xs font-medium transition-colors">
              New Project
            </button>
          </div>
        )}
      </div>

      {hotkeyWarning && (
        <div className="mx-3 mb-2 rounded-lg bg-[#3a2a1a] border border-[#8a5a2a] px-3 py-2 text-xs text-[#ffcf8a]">
          ⚠ Hotkey <b>{hotkeyWarning}</b> didn't register (likely already used by another app). Set a different one in Settings — clicks during recording still capture steps.
        </div>
      )}

      <div className="p-3 border-t border-surface-border">
        <button
          onClick={onToggleRecord}
          className={`w-full rounded-full h-10 text-sm font-semibold text-white transition-colors ${
            isRecording ? 'bg-surface-2 text-text-hi' : 'bg-danger hover:bg-[#c93a3f]'
          }`}
        >
          {isRecording ? '■ Stop' : '● Record'}
        </button>
      </div>
    </div>
  )
}
