import { useEffect, useImperativeHandle, useRef, forwardRef, useState, useCallback } from 'react'
import { useAppStore } from '../lib/store.js'
import { fileUrl, bustFileUrlCache } from '../lib/fileUrl.js'
import { toast, showConfirm } from '../lib/ui.js'

const HIGHLIGHT = '#F79646'
const ACCENT = '#4f8f2f'
const MIN_SCALE = 0.05
const MAX_SCALE = 8
const ZOOM_RANGE = Math.log(MAX_SCALE / MIN_SCALE)
const OCR_TIMEOUT_MS = 25000
const clamp01 = (value) => Math.min(1, Math.max(0, value))
const scaleFromSlider = (value) => MIN_SCALE * Math.exp((value / 100) * ZOOM_RANGE)
const sliderFromScale = (scale) => Math.round(clamp01(Math.log(scale / MIN_SCALE) / ZOOM_RANGE) * 100)

// Pure CSS-transform image viewer. The image sits at its natural pixel size inside a "stage"
// div; zoom/pan is a single GPU-composited `transform: translate() scale()` on that stage.
// Annotation overlays are percentage-positioned children of the stage, so they are laid out
// relative to the image itself and CANNOT drift from it at any zoom/pan/window size. All math
// is in CSS pixels, so display scaling (HiDPI / 125% / 150%) is handled by the browser and
// never enters our arithmetic.
const CanvasEditor = forwardRef(function CanvasEditor(_props, ref) {
  const containerRef = useRef(null)
  const stageRef = useRef(null)
  const ocrPopupRef = useRef(null)

  const currentIndex = useAppStore((s) => s.currentIndex)
  const steps = useAppStore((s) => s.steps)
  const step = currentIndex >= 0 ? steps[currentIndex] : null
  const tool = useAppStore((s) => s.tool)
  const setTool = useAppStore((s) => s.setTool)
  const setAnnotations = useAppStore((s) => s.setAnnotations)
  const setSelectedAnnotationIndex = useAppStore((s) => s.setSelectedAnnotationIndex)
  const selectedIdx = useAppStore((s) => s.selectedAnnotationIndex)

  const [src, setSrc] = useState(null)
  const [nat, setNat] = useState({ w: 0, h: 0 }) // natural image size
  const [zoomPct, setZoomPct] = useState(100)
  const [viewLocked, setViewLocked] = useState(false)
  const [draft, setDraft] = useState(null) // in-progress rectangle being drawn (normalized)
  const [, forceTick] = useState(0)
  const [ocrResult, setOcrResult] = useState(null) // { loading, text, error? } | null
  const ocrRequestRef = useRef(0) // bumped on every new OCR draw and on close, to ignore stale responses
  const [ocrCopied, setOcrCopied] = useState(false) // brief "Copied!" confirmation on the Copy button
  const [hasBackup, setHasBackup] = useState(false) // whether THIS screenshot has an original backup to restore from

  const viewRef = useRef({ scale: 1, tx: 0, ty: 0 })
  const userTransformedRef = useRef(false)
  const lockedScaleRef = useRef(null)
  const viewLockedRef = useRef(false)
  const dragRef = useRef(null)

  const toolRef = useRef(tool); toolRef.current = tool
  const idxRef = useRef(currentIndex); idxRef.current = currentIndex
  const stepRef = useRef(step); stepRef.current = step
  const natRef = useRef(nat); natRef.current = nat

  const applyView = useCallback(() => {
    const v = viewRef.current
    if (stageRef.current) {
      stageRef.current.style.transform = `translate(${v.tx}px, ${v.ty}px) scale(${v.scale})`
    }
    setZoomPct(Math.round(v.scale * 100))
    forceTick((t) => t + 1) // reposition the container-space selection handles
  }, [])

  const fit = useCallback(() => {
    const el = containerRef.current
    const { w, h } = natRef.current
    if (!el || !w || !h) return
    const cw = el.clientWidth, ch = el.clientHeight
    if (cw < 10 || ch < 10) return
    const scale = Math.min((cw - 32) / w, (ch - 32) / h, MAX_SCALE)
    viewRef.current = { scale, tx: (cw - w * scale) / 2, ty: (ch - h * scale) / 2 }
    applyView()
  }, [applyView])

  // --- load the current step's image ---
  useEffect(() => {
    if (!step || step.type !== 'image' || !step.imgPath) { setSrc(null); setNat({ w: 0, h: 0 }); return }
    let alive = true
    setSrc(null)
    fileUrl(step.imgPath).then((u) => { if (alive) setSrc(u) })
    return () => { alive = false }
    // step.version bumps after an in-place crop so the same path reloads
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentIndex, step?.imgPath, step?.version])

  // Tracks whether THIS screenshot has an original backup to restore from (set the first time
  // it's ever cropped) -- re-checked whenever the step or its image/version changes.
  useEffect(() => {
    let alive = true
    if (!step?.imgPath) { setHasBackup(false); return }
    window.sop.hasOriginalBackup(step.imgPath).then((v) => { if (alive) setHasBackup(v) })
    return () => { alive = false }
  }, [step?.imgPath, step?.version])

  // The OCR popup is local state, not tied to the step it read from -- without this, switching
  // to a different step (sidebar click) while it's open left it sitting on screen showing stale
  // text over the new step's image, which reads as "the OCR window won't close."
  useEffect(() => {
    ocrRequestRef.current += 1 // also ignore any still-in-flight read for the step we just left
    setOcrResult(null)
    dragRef.current = null
    setDraft(null)
  }, [currentIndex])

  // Escape closes the OCR popup, matching every other dialog in the app.
  useEffect(() => {
    function onKey(e) {
      if (e.key === 'Escape') { ocrRequestRef.current += 1; setOcrResult(null) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    if (!ocrResult) return
    function onOutsidePointerDown(e) {
      if (ocrPopupRef.current?.contains(e.target)) return
      ocrRequestRef.current += 1
      setOcrResult(null)
    }
    document.addEventListener('pointerdown', onOutsidePointerDown)
    return () => document.removeEventListener('pointerdown', onOutsidePointerDown)
  }, [ocrResult])

  useEffect(() => {
    function onWindowBlur() {
      const pointerId = dragRef.current?.pointerId
      dragRef.current = null
      setDraft(null)
      if (pointerId != null) {
        try { containerRef.current?.releasePointerCapture(pointerId) } catch {}
      }
    }
    window.addEventListener('blur', onWindowBlur)
    return () => window.removeEventListener('blur', onWindowBlur)
  }, [])

  function onImgLoad(e) {
    const w = e.target.naturalWidth, h = e.target.naturalHeight
    setNat({ w, h }); natRef.current = { w, h }
    userTransformedRef.current = lockedScaleRef.current != null
    // Keep the user's chosen zoom when moving between screenshots or after a crop.
    requestAnimationFrame(() => {
      const scale = lockedScaleRef.current
      if (scale == null) fit()
      else {
        const el = containerRef.current
        if (!el) return
        viewRef.current = {
          scale,
          tx: (el.clientWidth - w * scale) / 2,
          ty: (el.clientHeight - h * scale) / 2,
        }
        applyView()
      }
    })
  }

  // --- keep centered on container resize (until the user takes manual control) ---
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const ro = new ResizeObserver(() => { if (!userTransformedRef.current && !dragRef.current) fit() })
    ro.observe(el)
    return () => ro.disconnect()
  }, [fit])

  // --- coordinate helpers ---
  function screenToNorm(clientX, clientY) {
    const rect = containerRef.current.getBoundingClientRect()
    const v = viewRef.current
    const wx = (clientX - rect.left - v.tx) / v.scale
    const wy = (clientY - rect.top - v.ty) / v.scale
    return { nx: wx / natRef.current.w, ny: wy / natRef.current.h }
  }

  function clampedPoint(clientX, clientY) {
    const p = screenToNorm(clientX, clientY)
    return { nx: clamp01(p.nx), ny: clamp01(p.ny) }
  }

  // --- wheel zoom toward cursor ---
  function onWheel(e) {
    e.preventDefault()
    if (viewLockedRef.current) return
    if (dragRef.current || e.target.closest('[data-editor-control]')) return
    const rect = containerRef.current.getBoundingClientRect()
    const v = viewRef.current
    const cx = e.clientX - rect.left, cy = e.clientY - rect.top
    const factor = Math.pow(0.999, e.deltaY)
    const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, v.scale * factor))
    // keep the world point under the cursor fixed
    viewRef.current = {
      scale,
      tx: cx - ((cx - v.tx) / v.scale) * scale,
      ty: cy - ((cy - v.ty) / v.scale) * scale,
    }
    userTransformedRef.current = true
    lockedScaleRef.current = scale
    applyView()
  }

  function zoomTo(scale) {
    if (viewLockedRef.current) return
    const el = containerRef.current
    if (!el) return
    const v = viewRef.current
    const cx = el.clientWidth / 2, cy = el.clientHeight / 2
    scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale))
    viewRef.current = {
      scale,
      tx: cx - ((cx - v.tx) / v.scale) * scale,
      ty: cy - ((cy - v.ty) / v.scale) * scale,
    }
    userTransformedRef.current = true
    lockedScaleRef.current = scale
    applyView()
  }

  function zoomButton(mult) { zoomTo(viewRef.current.scale * mult) }

  function resetZoom() {
    if (viewLockedRef.current) return
    lockedScaleRef.current = null
    userTransformedRef.current = false
    fit()
  }

  function toggleViewLock() {
    const locked = !viewLockedRef.current
    viewLockedRef.current = locked
    setViewLocked(locked)
    if (locked && dragRef.current?.mode === 'pan') {
      const pointerId = dragRef.current.pointerId
      dragRef.current = null
      try { containerRef.current?.releasePointerCapture(pointerId) } catch {}
    }
  }

  function commitAnnotations(next) { setAnnotations(idxRef.current, next) }

  // --- pointer interactions on the surface ---
  function onPointerDown(e) {
    if (e.button !== 0) return
    // Nothing to pan/draw on an empty sub-step -- and setPointerCapture() below redirects the
    // browser's click-event synthesis to this container, which was silently swallowing the
    // click on the drop-zone's own "browse for an image" div underneath it.
    if (stepRef.current?.type === 'image' && !stepRef.current?.imgPath) return
    if (e.target.closest('[data-editor-control], button, input, textarea')) return
    const t = toolRef.current

    // Drawing tools: start a new rectangle in normalized coords.
    if (t === 'box' || t === 'blur' || t === 'crop' || t === 'ocr') {
      const p = screenToNorm(e.clientX, e.clientY)
      if (p.nx < 0 || p.nx > 1 || p.ny < 0 || p.ny > 1) return
      e.preventDefault()
      containerRef.current.setPointerCapture(e.pointerId)
      // OCR never mutates steps/meta -- no undo entry needed for a tool that only reads.
      if (t !== 'ocr') useAppStore.getState().pushUndoSnapshot(t === 'crop' ? 'crop image' : t === 'blur' ? 'add blur' : 'add highlight box')
      dragRef.current = { mode: 'draw', pointerId: e.pointerId, start: p, tool: t, stepIndex: idxRef.current, imgPath: stepRef.current.imgPath }
      setDraft({ x1: p.nx, y1: p.ny, x2: p.nx, y2: p.ny })
      return
    }
    // Select tool: empty space -> pan.
    if (viewLockedRef.current) { setSelectedAnnotationIndex(null); return }
    e.preventDefault()
    containerRef.current.setPointerCapture(e.pointerId)
    dragRef.current = { mode: 'pan', pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, v0: { ...viewRef.current } }
    setSelectedAnnotationIndex(null)
  }

  function onPointerMove(e) {
    const d = dragRef.current
    if (!d || d.pointerId !== e.pointerId) return
    if (d.mode === 'pan') {
      viewRef.current = { ...viewRef.current, tx: d.v0.tx + (e.clientX - d.startX), ty: d.v0.ty + (e.clientY - d.startY) }
      userTransformedRef.current = true
      applyView()
      return
    }
    if (d.mode === 'draw') {
      const p = clampedPoint(e.clientX, e.clientY)
      setDraft({ x1: d.start.nx, y1: d.start.ny, x2: p.nx, y2: p.ny })
      return
    }
    if (d.mode === 'move' || d.mode === 'resize') {
      const p = screenToNorm(e.clientX, e.clientY)
      const dnx = p.nx - d.lastNx, dny = p.ny - d.lastNy
      const anns = (useAppStore.getState().steps[idxRef.current]?.annotations || []).slice()
      if (!anns[d.index]) return
      const a = { ...anns[d.index] }
      if (d.mode === 'move') {
        const dx = Math.max(-Math.min(a.x1, a.x2), Math.min(1 - Math.max(a.x1, a.x2), dnx))
        const dy = Math.max(-Math.min(a.y1, a.y2), Math.min(1 - Math.max(a.y1, a.y2), dny))
        a.x1 += dx; a.x2 += dx; a.y1 += dy; a.y2 += dy
      }
      else {
        if (d.corner.includes('e')) a.x2 = clamp01(a.x2 + dnx)
        if (d.corner.includes('w')) a.x1 = clamp01(a.x1 + dnx)
        if (d.corner.includes('s')) a.y2 = clamp01(a.y2 + dny)
        if (d.corner.includes('n')) a.y1 = clamp01(a.y1 + dny)
      }
      anns[d.index] = a
      commitAnnotations(anns)
      d.lastNx = p.nx; d.lastNy = p.ny
    }
  }

  async function onPointerUp(e) {
    const d = dragRef.current
    if (!d || d.pointerId !== e.pointerId) return
    dragRef.current = null
    try { containerRef.current.releasePointerCapture(e.pointerId) } catch {}

    if (d.mode === 'draw') {
      setDraft(null)
      if (d.stepIndex !== idxRef.current || d.imgPath !== stepRef.current?.imgPath) return
      const end = clampedPoint(e.clientX, e.clientY)
      const dr = { x1: d.start.nx, y1: d.start.ny, x2: end.nx, y2: end.ny }
      const x1 = Math.min(dr.x1, dr.x2), x2 = Math.max(dr.x1, dr.x2)
      const y1 = Math.min(dr.y1, dr.y2), y2 = Math.max(dr.y1, dr.y2)
      // ignore accidental micro-drags (< ~8 screen px)
      if ((x2 - x1) * natRef.current.w * viewRef.current.scale < 8 ||
          (y2 - y1) * natRef.current.h * viewRef.current.scale < 8) return

      const t = d.tool
      if (t === 'crop') {
        const s = stepRef.current
        try {
          await window.sop.cropImage(s.imgPath, { x1, y1, x2, y2 })
          bustFileUrlCache(s.imgPath)
          useAppStore.getState().updateStep(d.stepIndex, { annotations: [], version: (s.version || 0) + 1 })
          if (idxRef.current === d.stepIndex) setTool('select')
        } catch (err) {
          toast(`Crop failed: ${err.message || err}`)
        }
        return
      }
      if (t === 'ocr') {
        setTool('select')
        // Bump the request token so a late/hung response from a PREVIOUS region (or one the
        // user already closed) can never clobber whatever the popup shows now.
        const requestId = ++ocrRequestRef.current
        setOcrResult({ loading: true, text: '' })
        try {
          // A stuck OCR call previously left "Reading text..." on screen indefinitely -- racing
          // it against a timeout means the popup always resolves one way or another, no matter
          // what happens on the main-process side.
          const text = await Promise.race([
            window.sop.ocrRegion(stepRef.current.imgPath, { x1, y1, x2, y2 }),
            new Promise((_, reject) => setTimeout(() => reject(new Error("Timed out reading text -- try a smaller region, or check Settings if this keeps happening.")), OCR_TIMEOUT_MS)),
          ])
          if (ocrRequestRef.current !== requestId) return // superseded by a newer request or a close
          const finalText = text || '(no text found)'
          setOcrResult({ loading: false, text: finalText })
          if (text) useAppStore.getState().pushOcrHistory(text) // keep it even after this popup is closed
        } catch (err) {
          if (ocrRequestRef.current !== requestId) return
          setOcrResult({ loading: false, text: '', error: err.message || String(err) })
        }
        return
      }
      const ann = t === 'box' ? { type: 'box', x1, y1, x2, y2, color: HIGHLIGHT } : { type: 'blur', x1, y1, x2, y2 }
      const next = [...(stepRef.current.annotations || []), ann]
      commitAnnotations(next)
      setSelectedAnnotationIndex(next.length - 1)
      setTool('select')
    }
  }

  function onPointerCancel(e) {
    if (dragRef.current?.pointerId !== e.pointerId) return
    dragRef.current = null
    setDraft(null)
    try { containerRef.current.releasePointerCapture(e.pointerId) } catch {}
  }

  function onLostPointerCapture(e) {
    if (dragRef.current?.pointerId !== e.pointerId) return
    dragRef.current = null
    setDraft(null)
  }

  function startMove(e, index) {
    e.stopPropagation()
    e.preventDefault()
    useAppStore.getState().pushUndoSnapshot('move annotation')
    containerRef.current.setPointerCapture(e.pointerId)
    const p = screenToNorm(e.clientX, e.clientY)
    setSelectedAnnotationIndex(index)
    dragRef.current = { mode: 'move', pointerId: e.pointerId, index, lastNx: p.nx, lastNy: p.ny }
  }

  function startResize(e, index, corner) {
    e.stopPropagation()
    e.preventDefault()
    useAppStore.getState().pushUndoSnapshot('resize annotation')
    containerRef.current.setPointerCapture(e.pointerId)
    const p = screenToNorm(e.clientX, e.clientY)
    setSelectedAnnotationIndex(index)
    dragRef.current = { mode: 'resize', pointerId: e.pointerId, index, corner, lastNx: p.nx, lastNy: p.ny }
  }

  // Crop overwrites the screenshot file on disk -- the app's undo/redo only ever reverted the
  // step's metadata (annotations/version), never the actual pixels already written, so a crop
  // was never really reversible. The main process keeps one real backup of the untouched
  // original the first time a screenshot is ever cropped; this restores from it directly,
  // independent of the undo/redo stack, so it survives even after closing and reopening the
  // project. Lives as a plain function (not just the imperative-handle method below) so the
  // corner button on the stage itself can call it directly too.
  async function doRestoreOriginal() {
    const s = stepRef.current
    const stepIndex = idxRef.current
    if (!s?.imgPath) return
    const ok = await showConfirm('Restore this screenshot to its original, uncropped version? Any crop on it will be discarded.', { confirmLabel: 'Restore', danger: true })
    if (!ok) return
    try {
      await window.sop.restoreOriginal(s.imgPath)
      bustFileUrlCache(s.imgPath)
      useAppStore.getState().updateStep(stepIndex, { annotations: [], version: (s.version || 0) + 1 })
      setSelectedAnnotationIndex(null)
      setHasBackup(false)
    } catch (err) {
      toast(`Restore failed: ${err.message || err}`)
    }
  }

  useImperativeHandle(ref, () => ({
    deleteSelected: () => {
      const i = useAppStore.getState().selectedAnnotationIndex
      if (i == null) return
      useAppStore.getState().pushUndoSnapshot('delete annotation')
      const anns = (stepRef.current.annotations || []).slice()
      anns.splice(i, 1)
      commitAnnotations(anns)
      setSelectedAnnotationIndex(null)
    },
    restoreOriginal: doRestoreOriginal,
  }))

  // --- attach an image to an empty sub-step (file picker or drag & drop) ---
  async function attachImage(srcPath) {
    const { screenshotsDir } = useAppStore.getState()
    if (!screenshotsDir) { toast('Create a project first (click Record or New).'); return }
    useAppStore.getState().pushUndoSnapshot('attach image')
    const { filePath } = await window.sop.importImage(srcPath, screenshotsDir)
    const shotSeq = useAppStore.getState().takeShotSeq()
    useAppStore.getState().updateStep(idxRef.current, { imgPath: filePath, shotSeq })
  }

  async function browseForImage() {
    const p = await window.sop.pickImage()
    if (p) await attachImage(p)
  }

  const [dropActive, setDropActive] = useState(false)
  async function onDropZoneDrop(e) {
    e.preventDefault()
    setDropActive(false)
    const file = e.dataTransfer.files && e.dataTransfer.files[0]
    if (!file || !/^image\//.test(file.type)) return
    const p = await window.sop.getDroppedFilePath(file)
    if (p) await attachImage(p)
  }

  const isImage = step?.type === 'image'
  const annotations = step?.annotations || []

  // normalized rect -> percent style within the stage (which is natW x natH)
  const pctBox = (a) => {
    const x1 = Math.min(a.x1, a.x2), y1 = Math.min(a.y1, a.y2)
    return {
      left: `${x1 * 100}%`, top: `${y1 * 100}%`,
      width: `${Math.abs(a.x2 - a.x1) * 100}%`, height: `${Math.abs(a.y2 - a.y1) * 100}%`,
    }
  }

  // selected box projected into container space, for constant-size resize handles
  const v = viewRef.current
  const handlesFor = (a) => {
    const x1 = Math.min(a.x1, a.x2), y1 = Math.min(a.y1, a.y2)
    const x2 = Math.max(a.x1, a.x2), y2 = Math.max(a.y1, a.y2)
    const sx = (nx) => v.tx + nx * natRef.current.w * v.scale
    const sy = (ny) => v.ty + ny * natRef.current.h * v.scale
    return { L: sx(x1), T: sy(y1), R: sx(x2), B: sy(y2) }
  }

  return (
    <div
      ref={containerRef}
      onWheel={onWheel}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onLostPointerCapture={onLostPointerCapture}
      className="relative flex-1 min-h-0 app-stage bg-[#0d0f13] overflow-hidden m-4 mt-0"
      style={{ cursor: tool === 'select' ? (viewLocked ? 'default' : 'grab') : 'crosshair', touchAction: 'none' }}
    >
      {/* Transformed stage: image + annotation overlays, all in image-relative % coords */}
      {isImage && src && (
        <div
          ref={stageRef}
          style={{ position: 'absolute', left: 0, top: 0, width: nat.w || 1, height: nat.h || 1, transformOrigin: '0 0', willChange: 'transform' }}
        >
          <img src={src} onLoad={onImgLoad} draggable={false} style={{ display: 'block', width: '100%', height: '100%', userSelect: 'none' }} alt="" />
          {step.border && (
            <div style={{ position: 'absolute', inset: 0, border: `${2 / v.scale}px solid #9aa0ab`, pointerEvents: 'none' }} />
          )}
          {annotations.map((a, i) =>
            a.type === 'box' ? (
              <div
                key={i}
                onPointerDown={(e) => tool === 'select' && startMove(e, i)}
                style={{
                  position: 'absolute', ...pctBox(a),
                  border: `${3 / v.scale}px solid ${a.color || HIGHLIGHT}`,
                  boxSizing: 'border-box',
                  cursor: tool === 'select' ? 'move' : 'inherit',
                }}
              />
            ) : (
              // backdrop-filter silently no-ops on some Chromium configs (software rendering /
              // GPU sandboxing), which made the blur tool look completely broken in the live
              // preview even though the real pixel blur baked into exports was unaffected. A
              // cropped duplicate of the image with a plain CSS `filter: blur()` -- much more
              // broadly supported than backdrop-filter -- fixes the preview without touching the
              // actual export path (sharp's own Gaussian blur, in renderAnnotatedImage()).
              <div
                key={i}
                onPointerDown={(e) => tool === 'select' && startMove(e, i)}
                style={{
                  position: 'absolute', ...pctBox(a),
                  overflow: 'hidden',
                  cursor: tool === 'select' ? 'move' : 'inherit',
                }}
              >
                {(() => {
                  const bx1 = Math.min(a.x1, a.x2), by1 = Math.min(a.y1, a.y2)
                  return (
                    <img
                      src={src}
                      draggable={false}
                      alt=""
                      style={{
                        position: 'absolute',
                        width: nat.w || 1, height: nat.h || 1,
                        left: `${-bx1 * (nat.w || 1)}px`, top: `${-by1 * (nat.h || 1)}px`,
                        filter: 'blur(18px)',
                        transform: 'scale(1.15)', transformOrigin: `${bx1 * 100}% ${by1 * 100}%`,
                        pointerEvents: 'none', userSelect: 'none',
                      }}
                    />
                  )
                })()}
              </div>
            )
          )}
          {/* live draft rectangle while drawing */}
          {draft && (
            <div style={{
              position: 'absolute', ...pctBox(draft),
              border: `${2 / v.scale}px dashed ${ACCENT}`,
              background: tool === 'crop' ? 'rgba(0,122,255,0.12)' : 'transparent',
              pointerEvents: 'none',
            }} />
          )}
        </div>
      )}

      {/* Constant-size resize handles for the selected box, drawn in container space */}
      {isImage && selectedIdx != null && annotations[selectedIdx] && (() => {
        const h = handlesFor(annotations[selectedIdx])
        const corners = [['nw', h.L, h.T], ['ne', h.R, h.T], ['sw', h.L, h.B], ['se', h.R, h.B]]
        return (
          <>
            <div style={{ position: 'absolute', left: h.L, top: h.T, width: h.R - h.L, height: h.B - h.T, border: `1.5px solid ${ACCENT}`, pointerEvents: 'none' }} />
            {corners.map(([c, x, y]) => (
              <div key={c}
                onPointerDown={(e) => startResize(e, selectedIdx, c)}
                style={{
                  position: 'absolute', left: x - 7, top: y - 7, width: 14, height: 14,
                  borderRadius: '50%', background: '#fff', border: `2px solid ${ACCENT}`,
                  cursor: `${c}-resize`, zIndex: 5,
                }}
              />
            ))}
          </>
        )
      })()}

      {!isImage && (
        <div className="absolute inset-0 flex items-center justify-center text-text-dim text-sm">No image for this step.</div>
      )}

      {/* Empty sub-step: framed drop zone -- drag an image in, or click to browse */}
      {isImage && !step.imgPath && (
        <div className="absolute inset-0 flex items-center justify-center p-10">
          <div
            onClick={browseForImage}
            onDragOver={(e) => { e.preventDefault(); setDropActive(true) }}
            onDragLeave={() => setDropActive(false)}
            onDrop={onDropZoneDrop}
            className={`w-full max-w-2xl aspect-video rounded-2xl border-2 border-dashed flex flex-col items-center justify-center gap-3 cursor-pointer transition-colors ${
              dropActive ? 'border-accent bg-accent/10' : 'border-surface-border bg-surface-1 hover:border-accent/60'
            }`}
          >
            <div className="text-4xl">🖼️</div>
            <div className="text-text-mid text-sm font-medium">Drag &amp; drop an image here</div>
            <div className="text-text-dim text-xs">or click to browse your files</div>
          </div>
        </div>
      )}

      {/* Lives on the stage itself, top-right, rather than in the drawing-tools row below --
          it's a one-off action tied to this specific screenshot, not a tool you switch into,
          so it only ever appears once there's actually a backup to restore from. */}
      {isImage && src && hasBackup && (
        <button
          data-editor-control
          onClick={doRestoreOriginal}
          title="Restore this screenshot to how it looked before it was ever cropped"
          className="absolute top-3 right-3 z-10 h-8 px-3 rounded-full bg-surface-2/95 border border-surface-border shadow-lg hover:bg-surface-1 text-text-mid hover:text-accent text-xs font-medium flex items-center gap-1.5 transition-colors"
        >
          ↺ Restore Original
        </button>
      )}

      {/* A fixed zoom rail keeps its value while drawing and across screenshots. */}
      {isImage && src && step.imgPath && nat.w > 0 && (
        <div data-editor-control className="absolute left-3 top-1/2 -translate-y-1/2 z-10 flex flex-col items-center gap-1 rounded-2xl bg-surface-2/95 border border-surface-border shadow-lg px-1.5 py-2 select-none">
          <button onClick={toggleViewLock} aria-pressed={viewLocked} className={`h-7 px-1.5 rounded-lg text-[10px] font-semibold ${viewLocked ? 'bg-accent text-white' : 'hover:bg-white/10 text-text-mid'}`} title={viewLocked ? 'Unlock image position and zoom' : 'Lock image position and zoom'} aria-label={viewLocked ? 'Unlock image' : 'Lock image'}>{viewLocked ? '🔒 Locked' : '🔓 Lock'}</button>
          <button onClick={() => zoomButton(1.25)} disabled={viewLocked} className="w-7 h-7 rounded-full hover:bg-white/10 text-text-mid text-lg leading-none disabled:opacity-40" title="Zoom in" aria-label="Zoom in">+</button>
          <input
            type="range"
            min="0"
            max="100"
            step="1"
            value={sliderFromScale(viewRef.current.scale)}
            onChange={(e) => zoomTo(scaleFromSlider(Number(e.target.value)))}
            disabled={viewLocked}
            aria-label="Image zoom"
            aria-valuetext={`${zoomPct}%`}
            title={`Zoom: ${zoomPct}%`}
            className="zoom-slider"
          />
          <button onClick={() => zoomButton(1 / 1.25)} disabled={viewLocked} className="w-7 h-7 rounded-full hover:bg-white/10 text-text-mid text-lg leading-none disabled:opacity-40" title="Zoom out" aria-label="Zoom out">−</button>
          <span className="text-[10px] text-text-mid tabular-nums leading-none">{zoomPct}%</span>
          <button onClick={resetZoom} disabled={viewLocked} className="h-6 px-1.5 rounded-md hover:bg-white/10 text-text-mid text-[10px] disabled:opacity-40" title="Fit image to view">Fit</button>
        </div>
      )}

      {/* OCR result: drag a box with the OCR tool to read exact on-screen text (real local
          OCR via tesseract.js, not a model guess) -- handy for matching spelling in a demo.
          stopPropagation on every pointer event is load-bearing here: this popup sits inside the
          same container that handles pan/draw via setPointerCapture (see onPointerDown above),
          and without it every click here -- including Close -- got hijacked by that container
          instead of reaching this popup's own buttons/textarea. */}
      {ocrResult && (
        <div
          ref={ocrPopupRef}
          data-editor-control
          onPointerDown={(e) => e.stopPropagation()}
          onPointerMove={(e) => e.stopPropagation()}
          onPointerUp={(e) => e.stopPropagation()}
          className="absolute bottom-3 left-3 right-3 z-20 max-w-md rounded-xl bg-surface-2/95 backdrop-blur border border-surface-border shadow-2xl p-3 animate-fade-in"
        >
          <div className="flex items-center justify-between mb-1.5">
            <span className="text-xs font-semibold text-text-dim uppercase tracking-wide">OCR Result</span>
            <button onClick={() => { ocrRequestRef.current += 1; setOcrResult(null) }} className="text-text-dim hover:text-text-hi text-sm">✕</button>
          </div>
          {ocrResult.loading ? (
            <div className="text-sm text-text-mid">Reading text…</div>
          ) : ocrResult.error ? (
            <div className="text-sm text-danger">{ocrResult.error}</div>
          ) : (
            <>
              <textarea
                value={ocrResult.text}
                onChange={(e) => { const v = e.target.value; setOcrResult((r) => ({ ...r, text: v })) }}
                rows={4}
                className="w-full text-sm text-text-hi bg-surface-1 border border-surface-border rounded-lg px-2 py-1.5 resize-none max-h-32 overflow-y-auto focus:outline-none focus:border-accent"
              />
              <button
                onClick={() => {
                  navigator.clipboard.writeText(ocrResult.text)
                  setOcrCopied(true)
                  setTimeout(() => setOcrCopied(false), 1200)
                }}
                className="mt-2 h-7 px-3 rounded-full bg-accent hover:bg-accent-hover text-white text-xs font-medium transition-colors"
              >
                {ocrCopied ? '✓ Copied' : '📋 Copy'}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )
})

export default CanvasEditor
