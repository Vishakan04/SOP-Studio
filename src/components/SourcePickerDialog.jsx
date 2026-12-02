import { useEffect, useRef, useState } from 'react'

// Pick a whole screen, an OS window, or a browser page opened in SOP Studio. External Chrome
// tabs cannot be selected individually through Electron's desktopCapturer.
export default function SourcePickerDialog({ onConfirm, onCancel }) {
  const [sources, setSources] = useState(null) // null while loading
  const [selected, setSelected] = useState(null)
  const [region, setRegion] = useState(null) // {x1,y1,x2,y2} normalized, committed
  const [draft, setDraft] = useState(null) // in-progress drag rect
  const [pageUrl, setPageUrl] = useState('')
  const [openingPage, setOpeningPage] = useState(false)
  const [error, setError] = useState('')
  const [captureTyping, setCaptureTyping] = useState(true)
  const previewRef = useRef(null)
  const dragStartRef = useRef(null)
  const draftRef = useRef(null)

  useEffect(() => {
    window.sop.listRecordingSources().then(setSources).catch((err) => { setSources([]); setError(err.message || String(err)) })
  }, [])

  async function openPage() {
    if (!pageUrl.trim() || openingPage) return
    setOpeningPage(true)
    setError('')
    try {
      const page = await window.sop.openBrowserPage(pageUrl.trim())
      setCaptureTyping(true)
      setSelected(page)
      setRegion(null)
    } catch (err) {
      setError(`Could not open page: ${err.message || err}`)
    } finally {
      setOpeningPage(false)
    }
  }

  async function refreshPage() {
    try { setSelected(await window.sop.refreshBrowserPage()); setError('') }
    catch (err) { setError(err.message || String(err)) }
  }

  function toNorm(e) {
    const rect = previewRef.current.getBoundingClientRect()
    return {
      nx: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
      ny: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)),
    }
  }

  function onPreviewPointerDown(e) {
    e.currentTarget.setPointerCapture(e.pointerId)
    const p = toNorm(e)
    dragStartRef.current = p
    draftRef.current = { x1: p.nx, y1: p.ny, x2: p.nx, y2: p.ny }
    setDraft(draftRef.current)
  }

  function onPreviewPointerMove(e) {
    if (!dragStartRef.current) return
    const p = toNorm(e)
    draftRef.current = { x1: dragStartRef.current.nx, y1: dragStartRef.current.ny, x2: p.nx, y2: p.ny }
    setDraft(draftRef.current)
  }

  function onPreviewPointerUp(e) {
    if (!dragStartRef.current) return
    const p = toNorm(e)
    const current = { x1: dragStartRef.current.nx, y1: dragStartRef.current.ny, x2: p.nx, y2: p.ny }
    dragStartRef.current = null
    draftRef.current = null
    const x1 = Math.min(current.x1, current.x2)
    const y1 = Math.min(current.y1, current.y2)
    const x2 = Math.max(current.x1, current.x2)
    const y2 = Math.max(current.y1, current.y2)
    setDraft(null)
    if (x2 - x1 < 0.02 || y2 - y1 < 0.02) return // ignore an accidental tap/micro-drag
    setRegion({ x1, y1, x2, y2 })
  }

  function confirm(useRegion) {
    onConfirm({
      sourceId: selected.id,
      type: selected.type,
      // The native source ID identifies the exact chosen window even if its title changes.
      name: selected.name,
      displayId: selected.displayId,
      region: useRegion ? region : null,
      captureTyping,
    })
  }

  const rect = draft || region
  const rectStyle = rect
    ? {
        left: `${Math.min(rect.x1, rect.x2) * 100}%`,
        top: `${Math.min(rect.y1, rect.y2) * 100}%`,
        width: `${Math.abs(rect.x2 - rect.x1) * 100}%`,
        height: `${Math.abs(rect.y2 - rect.y1) * 100}%`,
      }
    : null

  const screens = sources?.filter((s) => s.type === 'screen') || []
  const windows = sources?.filter((s) => s.type === 'window') || []

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4">
      <div className="w-[640px] max-h-[85vh] app-card flex flex-col overflow-hidden">
        <div className="shrink-0 p-4 border-b border-surface-border flex items-center justify-between">
          <h2 className="text-base font-semibold text-text-hi">
            {selected ? 'Pick an area to record' : 'What should this recording capture?'}
          </h2>
          <button onClick={onCancel} className="w-7 h-7 rounded-lg hover:bg-surface-2 text-text-dim transition-colors">✕</button>
        </div>

        {!selected ? (
          <div className="flex-1 overflow-y-auto p-4">
            {!sources ? (
              <div className="text-sm text-text-dim py-8 text-center">Loading available screens and windows…</div>
            ) : (
              <>
                <div className="text-xs font-semibold text-text-dim mb-2 tracking-wide">BROWSER PAGE</div>
                <div className="flex gap-2 mb-2">
                  <input type="url" value={pageUrl} onChange={(e) => setPageUrl(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') openPage() }} placeholder="https://example.com/page" aria-label="Browser page address" className="flex-1 min-w-0 rounded-lg bg-surface-2 border border-surface-border px-3 text-sm text-text-hi" />
                  <button onClick={openPage} disabled={!pageUrl.trim() || openingPage} className="px-4 py-2 rounded-lg bg-accent text-white text-sm disabled:opacity-40">{openingPage ? 'Opening…' : 'Open page'}</button>
                </div>
                <p className="text-xs text-text-dim mb-5 leading-relaxed">This opens a dedicated browser page. Sign in or navigate there, then return here to start recording. Only that page window is captured; keep it open and unminimized.</p>
                {error && <p className="text-xs text-danger mb-4">{error}</p>}
                {windows.length > 0 && (
                  <>
                    <div className="text-xs font-semibold text-text-dim mb-2 tracking-wide">A SPECIFIC WINDOW</div>
                    <div className="grid grid-cols-3 gap-3 mb-5">
                      {windows.map((s) => (
                        <button key={s.id} onClick={() => { setCaptureTyping(false); setSelected(s) }} className="rounded-lg overflow-hidden border border-surface-border hover:border-accent transition-colors text-left">
                          <img src={s.thumbnail} className="w-full aspect-video object-cover bg-surface-2" alt="" />
                          <div className="text-xs px-2 py-1.5 truncate text-text-mid">{s.name}</div>
                        </button>
                      ))}
                    </div>
                  </>
                )}
                {screens.length > 0 && (
                  <>
                    <div className="text-xs font-semibold text-text-dim mb-2 tracking-wide">ENTIRE SCREEN</div>
                    <div className="grid grid-cols-3 gap-3 mb-5">
                      {screens.map((s) => (
                        <button
                          key={s.id}
                          onClick={() => { setCaptureTyping(false); setSelected(s) }}
                          className="rounded-lg overflow-hidden border border-surface-border hover:border-accent transition-colors text-left"
                        >
                          <img src={s.thumbnail} className="w-full aspect-video object-cover bg-surface-2" alt="" />
                          <div className="text-xs px-2 py-1.5 truncate text-text-mid">{s.name}</div>
                        </button>
                      ))}
                    </div>
                  </>
                )}
                <p className="text-xs text-text-dim mt-5 leading-relaxed">
                  To record an existing Chrome or Edge tab, move it into its own browser window and choose that window above. The browser-page option opens a page inside SOP Studio.
                </p>
              </>
            )}
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto p-4">
            <div className="text-sm text-text-mid mb-3">
              <span className="font-medium text-text-hi">{selected.name}</span> — drag on the preview below to record just that area, or record the whole {selected.type === 'browserPage' ? 'page' : selected.type === 'window' ? 'window' : 'screen'}.
            </div>
            {selected.type === 'browserPage' && <button onClick={refreshPage} className="text-xs text-accent hover:underline mb-3">Refresh page preview after signing in or navigating</button>}
            {error && <p className="text-xs text-danger mb-3">{error}</p>}
            <div
              ref={previewRef}
              onPointerDown={onPreviewPointerDown}
              onPointerMove={onPreviewPointerMove}
              onPointerUp={onPreviewPointerUp}
              onPointerCancel={() => { dragStartRef.current = null; draftRef.current = null; setDraft(null) }}
              className="relative rounded-lg overflow-hidden border border-surface-border select-none cursor-crosshair"
            >
              <img src={selected.thumbnail} className="w-full block pointer-events-none" draggable={false} alt="" />
              {rectStyle && (
                <div className="absolute border-2 border-accent bg-accent/20 pointer-events-none" style={rectStyle} />
              )}
            </div>
            {region && (
              <button onClick={() => setRegion(null)} className="text-xs text-text-dim hover:text-text-mid mt-2 underline">
                Clear region
              </button>
            )}
            <label className="flex items-start gap-2 mt-4 text-xs text-text-mid leading-relaxed">
              <input type="checkbox" checked={captureTyping} onChange={(e) => setCaptureTyping(e.target.checked)} className="mt-0.5 accent-accent" />
              <span>Capture typing as a screenshot and add it to the caption. {selected.type === 'browserPage' ? 'Password fields are excluded.' : 'For other apps this uses English keyboard input; pasted text may be missed, and password fields cannot be detected. Enable only when safe to record what you type.'}</span>
            </label>
            <div className="flex gap-2 mt-4">
              <button
                onClick={() => { setSelected(null); setRegion(null); setDraft(null) }}
                className="h-9 px-4 rounded-full bg-surface-2 text-sm hover:bg-surface-border transition-colors"
              >
                ← Back
              </button>
              <button
                onClick={() => confirm(false)}
                className="flex-1 h-9 rounded-full bg-surface-2 text-sm hover:bg-surface-border transition-colors"
              >
                Record Full {selected.type === 'screen' ? 'Screen' : selected.type === 'browserPage' ? 'Page' : 'Window'}
              </button>
              <button
                onClick={() => confirm(true)}
                disabled={!region}
                className="flex-1 h-9 rounded-full bg-accent text-white text-sm font-medium hover:bg-accent-hover disabled:opacity-40 transition-colors"
              >
                Record This Region
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
