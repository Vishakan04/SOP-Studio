import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAppStore } from '../lib/store.js'
import { fileUrl } from '../lib/fileUrl.js'
import { sanitizeCaptionHtml } from '../lib/richCaption.js'
import { toast } from '../lib/ui.js'

const HIGHLIGHT = '#F79646'
const MOVE_MS = 900 // cursor glide duration
const ARRIVE_HOLD_MS = 1300 // pause after the click ripple before auto-advancing

// Center of the step's own highlight box (the one drawn at capture time), normalized 0-1.
// Falls back to the image center if a step somehow has no box annotation.
function targetFor(step) {
  const box = (step.annotations || []).find((a) => a.type === 'box')
  if (!box) return { nx: 0.5, ny: 0.5 }
  return { nx: (box.x1 + box.x2) / 2, ny: (box.y1 + box.y2) / 2 }
}

function findInitialIndex(imageSteps, currentIndex) {
  const found = imageSteps.findIndex((x) => x.i === currentIndex)
  return found >= 0 ? found : 0
}

// PowerPoint-style replay: no video processing at all. Each image step is shown at full
// original quality with its real annotations, and a cursor glyph glides from the previous
// step's click point to this step's click point, then pulses -- purely synthesized from the
// coordinates already captured, so it costs nothing in disk space or dependencies.
// Only actual screenshots ever appear here -- section headers/notes/code are structural, not
// something to "click through" in a slideshow, so they're filtered out entirely.
export default function ReviewPage() {
  const steps = useAppStore((s) => s.steps)
  const meta = useAppStore((s) => s.meta)
  const setView = useAppStore((s) => s.setView)
  const stepNumberFor = useAppStore((s) => s.stepNumberFor)
  const setAnnotations = useAppStore((s) => s.setAnnotations)
  const updateStep = useAppStore((s) => s.updateStep)

  // Each entry keeps the original store index (i) alongside the step (s) -- annotations edits
  // and step numbering both need to address the real, unfiltered steps array.
  const imageSteps = useMemo(
    () => steps.map((s, i) => ({ s, i })).filter((x) => x.s.type === 'image' && x.s.imgPath),
    [steps]
  )

  // Open on whichever step was selected in the editor, not always the start.
  const [index, setIndex] = useState(() => {
    const st = useAppStore.getState()
    const initial = st.steps.map((s, i) => ({ s, i })).filter((x) => x.s.type === 'image' && x.s.imgPath)
    return findInitialIndex(initial, st.currentIndex)
  })
  const [playing, setPlaying] = useState(false)
  const [savingHtml, setSavingHtml] = useState(false)
  const [src, setSrc] = useState(null)
  const [nat, setNat] = useState({ w: 0, h: 0 })
  const [cursor, setCursor] = useState({ nx: 0.5, ny: 0.5 })
  const [arrived, setArrived] = useState(false)
  const [editMode, setEditMode] = useState(false)
  const [dragging, setDragging] = useState(false)

  const containerRef = useRef(null)
  const stageRef = useRef(null)
  const viewRef = useRef({ scale: 1, tx: 0, ty: 0 })
  const natRef = useRef({ w: 0, h: 0 }); natRef.current = nat
  const timers = useRef([])
  const lastTargetRef = useRef({ nx: 0.5, ny: 0.5 })
  const playingRef = useRef(false)
  playingRef.current = playing
  const dragRef = useRef(null)

  const entry = imageSteps[index]
  const step = entry?.s
  const originalIndex = entry?.i

  const clearTimers = () => { timers.current.forEach(clearTimeout); timers.current = [] }
  const after = (ms, fn) => { const t = setTimeout(fn, ms); timers.current.push(t); return t }

  const applyView = useCallback(() => {
    const v = viewRef.current
    if (stageRef.current) stageRef.current.style.transform = `translate(${v.tx}px, ${v.ty}px) scale(${v.scale})`
  }, [])

  const fit = useCallback(() => {
    const el = containerRef.current
    const { w, h } = nat
    if (!el || !w || !h) return
    const cw = el.clientWidth, ch = el.clientHeight
    if (cw < 10 || ch < 10) return
    const scale = Math.min((cw - 48) / w, (ch - 48) / h, 4)
    viewRef.current = { scale, tx: (cw - w * scale) / 2, ty: (ch - h * scale) / 2 }
    applyView()
  }, [nat, applyView])

  useEffect(() => { fit() }, [fit])
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const ro = new ResizeObserver(() => fit())
    ro.observe(el)
    return () => ro.disconnect()
  }, [fit])

  // Load the current slide's image and drive the glide -> arrive -> [auto-advance] sequence.
  useEffect(() => {
    clearTimers()
    setArrived(false)
    setEditMode(false)
    if (!step) { setSrc(null); return }
    let alive = true
    fileUrl(step.imgPath).then((u) => { if (alive) setSrc(u) })

    // Start the cursor at a custom point if this step has one set (edit mode below), otherwise
    // wherever the previous slide left it -- that continuity is what sells the "PowerPoint-
    // style" feel across separate screenshots when there's no custom path.
    const startPoint = step.pointerFrom || lastTargetRef.current
    setCursor(startPoint)
    const target = targetFor(step)
    after(150, () => setCursor(target))
    after(150 + MOVE_MS, () => {
      setArrived(true)
      lastTargetRef.current = target
      if (playingRef.current) after(ARRIVE_HOLD_MS, goNext)
    })

    return () => { alive = false; clearTimers() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index])

  function goNext() {
    if (index + 1 < imageSteps.length) setIndex(index + 1)
    else setPlaying(false)
  }
  function goPrev() {
    clearTimers()
    setIndex((i) => Math.max(0, i - 1))
  }
  async function onSaveHtml() {
    const defaultName = `${meta.less || ''}-${meta.demo || ''}`.replace(/\s+/g, '_') + '.html'
    const outPath = await window.sop.pickSaveHtml(defaultName)
    if (!outPath) return
    setSavingHtml(true)
    try {
      const finalPath = await window.sop.exportHtml(outPath, { meta, steps })
      await window.sop.openPath(finalPath)
    } catch (e) {
      toast(`Save as HTML failed: ${e.message || e}`)
    } finally {
      setSavingHtml(false)
    }
  }

  function togglePlay() {
    if (playing) {
      clearTimers()
      setPlaying(false)
      return
    }
    setEditMode(false)
    setPlaying(true)
    if (index >= imageSteps.length - 1) { setIndex(0); return } // the [index] effect drives the fresh sequence
    if (arrived) after(ARRIVE_HOLD_MS, goNext)
    // else: still mid-glide -- the pending arrival timeout checks playingRef.current and takes over
  }

  // --- Edit mode: reposition where the pointer lands by dragging/resizing the box directly
  // in this preview. Edits write straight to the real step data (the same store CanvasEditor
  // and the exports read from), so they autosave and show up everywhere else immediately --
  // there is no separate "save" step here, unlike the standalone HTML export.
  function screenToNorm(clientX, clientY) {
    const rect = containerRef.current.getBoundingClientRect()
    const v = viewRef.current
    const wx = (clientX - rect.left - v.tx) / v.scale
    const wy = (clientY - rect.top - v.ty) / v.scale
    return { nx: wx / natRef.current.w, ny: wy / natRef.current.h }
  }

  function boxIndex() {
    return (step.annotations || []).findIndex((a) => a.type === 'box')
  }

  function commitBox(box) {
    const bi = boxIndex()
    if (bi < 0) return
    const anns = step.annotations.slice()
    anns[bi] = box
    setAnnotations(originalIndex, anns)
    const t = { nx: (box.x1 + box.x2) / 2, ny: (box.y1 + box.y2) / 2 }
    lastTargetRef.current = t
    setCursor(t)
  }

  function startMove(e) {
    if (!editMode) return
    const bi = boxIndex()
    if (bi < 0) return
    useAppStore.getState().pushUndoSnapshot('move highlight box')
    e.currentTarget.setPointerCapture(e.pointerId)
    setDragging(true)
    const box = step.annotations[bi]
    const start = screenToNorm(e.clientX, e.clientY)
    dragRef.current = { mode: 'move', orig: { ...box }, start }
  }

  function startResize(e, corner) {
    e.stopPropagation()
    const bi = boxIndex()
    if (bi < 0) return
    useAppStore.getState().pushUndoSnapshot('resize highlight box')
    e.currentTarget.setPointerCapture(e.pointerId)
    setDragging(true)
    dragRef.current = { mode: 'resize', corner, orig: { ...step.annotations[bi] } }
  }

  // The "from" marker is a second, independent point per step -- where the animated cursor
  // starts its glide, as opposed to the highlight box (where it lands). Dragging it sets
  // step.pointerFrom, persisted like any other step data; leaving it unset just keeps the
  // default behavior (continue from wherever the previous step's cursor landed).
  function startMoveFrom(e) {
    if (!editMode) return
    e.stopPropagation()
    useAppStore.getState().pushUndoSnapshot('move cursor start point')
    e.currentTarget.setPointerCapture(e.pointerId)
    setDragging(true)
    dragRef.current = { mode: 'moveFrom' }
  }

  function resetPath() {
    useAppStore.getState().pushUndoSnapshot('reset cursor path')
    updateStep(originalIndex, { pointerFrom: null })
    setCursor(lastTargetRef.current)
  }

  function onDragMove(e) {
    const d = dragRef.current
    if (!d) return
    const p = screenToNorm(e.clientX, e.clientY)
    if (d.mode === 'moveFrom') {
      updateStep(originalIndex, { pointerFrom: p })
      setCursor(p)
      return
    }
    const box = { ...d.orig }
    if (d.mode === 'move') {
      const dx = p.nx - d.start.nx, dy = p.ny - d.start.ny
      box.x1 = d.orig.x1 + dx; box.x2 = d.orig.x2 + dx
      box.y1 = d.orig.y1 + dy; box.y2 = d.orig.y2 + dy
    } else {
      if (d.corner === 'nw') { box.x1 = p.nx; box.y1 = p.ny }
      if (d.corner === 'ne') { box.x2 = p.nx; box.y1 = p.ny }
      if (d.corner === 'sw') { box.x1 = p.nx; box.y2 = p.ny }
      if (d.corner === 'se') { box.x2 = p.nx; box.y2 = p.ny }
    }
    commitBox(box)
  }

  function onDragEnd() {
    const wasBoxDrag = dragRef.current && dragRef.current.mode !== 'moveFrom'
    dragRef.current = null
    setDragging(false)
    if (wasBoxDrag) setArrived(true)
  }

  if (!step) {
    return (
      <div className="w-screen h-screen flex flex-col items-center justify-center gap-4 bg-surface-0 text-text-mid">
        <div>No screenshots to review yet.</div>
        <button onClick={() => setView('editor')} className="h-9 px-4 rounded-full bg-accent text-white text-sm font-semibold">Back to Editor</button>
      </div>
    )
  }

  const v = viewRef.current

  return (
    <div className="w-screen h-screen flex flex-col bg-surface-0">
      <div className="flex items-center justify-between px-5 py-3 border-b border-surface-border shrink-0">
        <div className="text-sm text-text-mid">Step {stepNumberFor(originalIndex)} — {index + 1} / {imageSteps.length}</div>
        <button onClick={() => setView('editor')} className="h-8 px-3 rounded-lg bg-surface-2 hover:bg-surface-border text-sm transition-colors">✕ Close</button>
      </div>

      <div ref={containerRef} className="relative flex-1 min-h-0 overflow-hidden m-4 mb-2 app-stage bg-[#0d0f13] flex items-center justify-center">
        {src && (
          <div ref={stageRef} style={{ position: 'absolute', left: 0, top: 0, width: nat.w || 1, height: nat.h || 1, transformOrigin: '0 0' }}>
            <img
              src={src}
              draggable={false}
              onLoad={(e) => setNat({ w: e.target.naturalWidth, h: e.target.naturalHeight })}
              style={{ display: 'block', width: '100%', height: '100%', userSelect: 'none' }}
              alt=""
            />
            {step.border && <div style={{ position: 'absolute', inset: 0, border: `${2 / v.scale}px solid #9aa0ab` }} />}
            {(step.annotations || []).map((a, i) => {
              const x1 = Math.min(a.x1, a.x2), y1 = Math.min(a.y1, a.y2)
              const box = { left: `${x1 * 100}%`, top: `${y1 * 100}%`, width: `${Math.abs(a.x2 - a.x1) * 100}%`, height: `${Math.abs(a.y2 - a.y1) * 100}%` }
              return a.type === 'box' ? (
                <div
                  key={i}
                  onPointerDown={startMove}
                  onPointerMove={onDragMove}
                  onPointerUp={onDragEnd}
                  style={{
                    position: 'absolute', ...box,
                    border: `${3 / v.scale}px ${editMode ? 'dashed' : 'solid'} ${a.color || HIGHLIGHT}`,
                    boxSizing: 'border-box',
                    cursor: editMode ? 'move' : 'default',
                    pointerEvents: editMode ? 'auto' : 'none',
                  }}
                />
              ) : (
                <div key={i} style={{ position: 'absolute', ...box, backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)', pointerEvents: 'none' }} />
              )
            })}
            {editMode && boxIndex() >= 0 && (() => {
              const box = step.annotations[boxIndex()]
              const x1 = Math.min(box.x1, box.x2), y1 = Math.min(box.y1, box.y2)
              const x2 = Math.max(box.x1, box.x2), y2 = Math.max(box.y1, box.y2)
              const corners = { nw: [x1, y1], ne: [x2, y1], sw: [x1, y2], se: [x2, y2] }
              const size = 16 / v.scale
              return Object.entries(corners).map(([corner, [cx, cy]]) => (
                <div
                  key={corner}
                  onPointerDown={(e) => startResize(e, corner)}
                  onPointerMove={onDragMove}
                  onPointerUp={onDragEnd}
                  style={{
                    position: 'absolute',
                    left: `${cx * 100}%`, top: `${cy * 100}%`,
                    width: size, height: size,
                    marginLeft: -size / 2, marginTop: -size / 2,
                    borderRadius: '50%', background: '#4f8f2f', border: `${2 / v.scale}px solid #fff`,
                    cursor: corner === 'nw' || corner === 'se' ? 'nwse-resize' : 'nesw-resize',
                    zIndex: 10,
                  }}
                />
              ))
            })()}
            {editMode && (() => {
              const start = step.pointerFrom || lastTargetRef.current
              const target = targetFor(step)
              return (
                <>
                  {/* the path the cursor will travel, so dragging the start point shows exactly
                      what the replay will do */}
                  <svg style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', overflow: 'visible', pointerEvents: 'none' }}>
                    <line
                      x1={`${start.nx * 100}%`} y1={`${start.ny * 100}%`}
                      x2={`${target.nx * 100}%`} y2={`${target.ny * 100}%`}
                      stroke="#2f9e5c" strokeWidth={2 / v.scale} strokeDasharray={`${6 / v.scale} ${4 / v.scale}`}
                    />
                  </svg>
                  <div
                    onPointerDown={startMoveFrom}
                    onPointerMove={onDragMove}
                    onPointerUp={onDragEnd}
                    title="Drag to set where the mouse starts from for this step"
                    style={{
                      position: 'absolute', left: `${start.nx * 100}%`, top: `${start.ny * 100}%`,
                      width: 18 / v.scale, height: 18 / v.scale,
                      marginLeft: -9 / v.scale, marginTop: -9 / v.scale,
                      borderRadius: '50%', background: '#2f9e5c', border: `${2 / v.scale}px solid #fff`,
                      cursor: 'grab', zIndex: 9,
                    }}
                  />
                </>
              )
            })()}
            {/* synthesized pointer: a plain arrow glyph + an orange "highlighter" glow around
                the tip (not a literal mouse-device icon) -- glides between click points, then
                pulses on arrival. Same visual language as the standalone HTML export below. */}
            <div
              style={{
                position: 'absolute',
                left: `${cursor.nx * 100}%`,
                top: `${cursor.ny * 100}%`,
                transition: dragging ? 'none' : `left ${MOVE_MS}ms ease-in-out, top ${MOVE_MS}ms ease-in-out`,
                width: `${26 / v.scale}px`, height: `${26 / v.scale}px`,
                pointerEvents: 'none',
                filter: 'drop-shadow(0 2px 4px rgba(0,0,0,0.5))',
              }}
            >
              <span
                style={{
                  position: 'absolute', left: `${6 / v.scale}px`, top: `${6 / v.scale}px`,
                  width: `${34 / v.scale}px`, height: `${34 / v.scale}px`,
                  marginLeft: `${-17 / v.scale}px`, marginTop: `${-17 / v.scale}px`,
                  borderRadius: '50%',
                  background: 'radial-gradient(circle, rgba(247,150,70,0.55) 0%, rgba(247,150,70,0.15) 60%, rgba(247,150,70,0) 75%)',
                  animation: 'sop-pulse 1.4s ease-in-out infinite',
                }}
              />
              <svg width="100%" height="100%" viewBox="0 0 26 26" style={{ position: 'relative' }}>
                <path d="M4 2 L4 21 L9 16.5 L12.5 24 L16 22.5 L12.5 15 L20 15 Z" fill="#ffffff" stroke="#1c1f26" strokeWidth="1.4" strokeLinejoin="round" />
              </svg>
              {arrived && (
                <span
                  style={{
                    position: 'absolute', left: `${6 / v.scale}px`, top: `${6 / v.scale}px`,
                    width: `${10 / v.scale}px`, height: `${10 / v.scale}px`,
                    marginLeft: `${-5 / v.scale}px`, marginTop: `${-5 / v.scale}px`,
                    borderRadius: '50%',
                    border: `${2 / v.scale}px solid ${HIGHLIGHT}`, animation: 'sop-ripple 0.7s ease-out',
                  }}
                />
              )}
            </div>
          </div>
        )}
      </div>

      {/* Same trusted <b>/<u>/<i>/<span> markup the HTML export renders -- shown for real here
          too, so the in-app preview matches what viewers actually see, not a flattened stand-in. */}
      <div
        className="px-6 pb-2 text-center text-sm text-text-mid truncate shrink-0"
        dangerouslySetInnerHTML={{ __html: sanitizeCaptionHtml(step.caption || '') }}
      />

      <div className="flex items-center justify-center gap-3 px-5 py-4 shrink-0">
        <button onClick={goPrev} disabled={index === 0} className="h-9 px-4 rounded-full bg-surface-2 hover:bg-surface-border disabled:opacity-30 text-sm transition-colors">⏮ Prev</button>
        <button onClick={togglePlay} className="h-10 px-5 rounded-full bg-accent hover:bg-accent-hover text-white text-sm font-semibold transition-colors">
          {playing ? '⏸ Pause' : '▶ Play'}
        </button>
        <button onClick={goNext} disabled={index >= imageSteps.length - 1} className="h-9 px-4 rounded-full bg-surface-2 hover:bg-surface-border disabled:opacity-30 text-sm transition-colors">Next ⏭</button>
        <button
          onClick={() => setEditMode((e) => !e)}
          title="Drag the box to move where the pointer lands, or drag the green dot to change where it starts from"
          className={`h-9 px-4 rounded-full text-sm transition-colors ${editMode ? 'bg-accent text-white' : 'bg-surface-2 hover:bg-surface-border'}`}
        >
          ✏️ {editMode ? 'Editing…' : 'Edit'}
        </button>
        {editMode && step.pointerFrom && (
          <button
            onClick={resetPath}
            title="Go back to continuing from the previous step's landing point"
            className="h-9 px-4 rounded-full bg-surface-2 hover:bg-surface-border text-sm transition-colors"
          >
            ↺ Reset Path
          </button>
        )}
        <button
          onClick={onSaveHtml}
          disabled={savingHtml}
          title="Export this whole slideshow as a self-contained HTML file"
          className="h-9 px-4 rounded-full bg-surface-2 hover:bg-surface-border disabled:opacity-50 text-sm transition-colors"
        >
          {savingHtml ? 'Saving…' : '💾 Save as HTML'}
        </button>
      </div>
      <style>{`
        @keyframes sop-ripple { from { opacity: 1; scale: 0.4; } to { opacity: 0; scale: 2.2; } }
        @keyframes sop-pulse { 0%, 100% { transform: scale(0.85); opacity: 0.85; } 50% { transform: scale(1.15); opacity: 1; } }
      `}</style>
    </div>
  )
}
