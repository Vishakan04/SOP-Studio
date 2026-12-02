import { useEffect } from 'react'
import { useAppStore } from '../lib/store.js'

const TOAST_DURATIONS = { error: 8000, info: 5000, success: 4000 }
const TOAST_ICON = { error: '⚠', info: 'ℹ', success: '✓' }
const TOAST_COLOR_VAR = { error: 'var(--color-danger)', info: 'var(--color-accent)', success: 'var(--color-success)' }

function Toast({ id, message, type }) {
  const dismissToast = useAppStore((s) => s.dismissToast)
  useEffect(() => {
    const t = setTimeout(() => dismissToast(id), TOAST_DURATIONS[type] || 6000)
    return () => clearTimeout(t)
  }, [id, type, dismissToast])

  return (
    <div
      className="app-card w-80 pl-3 pr-2 py-2.5 flex items-start gap-2.5 animate-fade-in"
      style={{ borderLeft: `3px solid ${TOAST_COLOR_VAR[type] || TOAST_COLOR_VAR.error}` }}
    >
      <span className="shrink-0 mt-0.5 text-sm" style={{ color: TOAST_COLOR_VAR[type] || TOAST_COLOR_VAR.error }}>
        {TOAST_ICON[type] || TOAST_ICON.error}
      </span>
      <span className="flex-1 min-w-0 text-sm text-text-hi whitespace-pre-wrap break-words">{message}</span>
      <button onClick={() => dismissToast(id)} className="shrink-0 text-text-dim hover:text-text-hi text-sm leading-none px-0.5">✕</button>
    </div>
  )
}

// Our own toast stack -- replaces every alert() in the app so a failure/confirmation always
// renders with the rest of the product's design language instead of a native browser dialog.
export function ToastHost() {
  const toasts = useAppStore((s) => s.toasts)
  if (!toasts.length) return null
  return (
    <div className="fixed top-4 right-4 z-[60] flex flex-col gap-2 items-end pointer-events-none">
      {toasts.map((t) => (
        <div key={t.id} className="pointer-events-auto">
          <Toast {...t} />
        </div>
      ))}
    </div>
  )
}

// Our own confirm() replacement -- see src/lib/ui.js's showConfirm(), an async drop-in for the
// native window.confirm() that resolves true/false the same way once the user picks a button.
export function ConfirmDialogHost() {
  const req = useAppStore((s) => s.confirmRequest)
  const resolveConfirm = useAppStore((s) => s.resolveConfirm)
  if (!req) return null
  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[70] animate-fade-in" onClick={() => resolveConfirm(false)}>
      <div className="w-[400px] app-card p-5" onClick={(e) => e.stopPropagation()}>
        <p className="text-sm text-text-hi whitespace-pre-wrap mb-5">{req.message}</p>
        <div className="flex justify-end gap-2">
          <button onClick={() => resolveConfirm(false)} className="h-9 px-4 rounded-full bg-surface-2 hover:bg-surface-border text-sm transition-colors">
            {req.cancelLabel}
          </button>
          <button
            onClick={() => resolveConfirm(true)}
            className={`h-9 px-4 rounded-full text-white text-sm font-medium transition-colors ${
              req.danger ? 'bg-danger hover:bg-[#c93a3f]' : 'bg-accent hover:bg-accent-hover'
            }`}
          >
            {req.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
