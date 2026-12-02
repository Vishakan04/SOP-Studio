import { useEffect, useState, useRef } from 'react'

function formatElapsed(ms) {
  const total = Math.max(0, Math.floor(ms / 1000))
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

export default function OverlayApp() {
  const [stepCount, setStepCount] = useState(0)
  const [isPaused, setIsPaused] = useState(false)
  const [elapsedMs, setElapsedMs] = useState(0)
  const startRef = useRef(Date.now())
  const pausedAccumRef = useRef(0)
  const pauseStartRef = useRef(null)

  useEffect(() => {
    window.sop.getRecordingState().then((s) => {
      startRef.current = s.startTime || Date.now()
      pausedAccumRef.current = s.pausedMs || 0
      setStepCount(s.stepCount || 0)
      setIsPaused(!!s.isPaused)
      if (s.isPaused) pauseStartRef.current = Date.now()
    })
    const off = window.sop.onOverlayUpdate((data) => {
      if (typeof data.stepCount === 'number') setStepCount(data.stepCount)
      if (typeof data.isPaused === 'boolean') {
        setIsPaused(data.isPaused)
        if (data.isPaused) {
          pauseStartRef.current = Date.now()
        } else if (pauseStartRef.current) {
          pausedAccumRef.current += Date.now() - pauseStartRef.current
          pauseStartRef.current = null
        }
      }
    })
    return off
  }, [])

  useEffect(() => {
    const id = setInterval(() => {
      if (isPaused) return
      const pausedSoFar = pausedAccumRef.current + (pauseStartRef.current ? Date.now() - pauseStartRef.current : 0)
      setElapsedMs(Date.now() - startRef.current - pausedSoFar)
    }, 500)
    return () => clearInterval(id)
  }, [isPaused])

  return (
    <div className="w-full h-full flex items-center justify-center p-2">
      <div className="titlebar-drag flex items-center gap-3 bg-[#1c1f26]/90 backdrop-blur rounded-full border border-white/10 shadow-2xl px-4 py-2.5 select-none">
        <div className="w-2 h-2 rounded-full bg-danger animate-pulse" />
        <span className="font-mono text-[15px] font-semibold text-accent tabular-nums">{formatElapsed(elapsedMs)}</span>
        <span className="text-xs text-text-mid">Steps: {stepCount}</span>
        <button
          onClick={() => window.sop.overlayTogglePause()}
          className="titlebar-no-drag w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center text-white transition-colors"
          title={isPaused ? 'Resume' : 'Pause'}
        >
          {isPaused ? '▶' : '⏸'}
        </button>
        <button
          onClick={() => window.sop.overlayStop()}
          className="titlebar-no-drag w-8 h-8 rounded-full bg-danger hover:bg-[#d70015] flex items-center justify-center text-white transition-colors"
          title="Stop recording"
        >
          ■
        </button>
      </div>
    </div>
  )
}
