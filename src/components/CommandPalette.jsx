import { useEffect, useRef, useState } from 'react'

// Global Ctrl/Cmd+K palette. Takes a flat `commands` list from App.jsx (which owns every
// action already) instead of duplicating handler logic here -- this component is pure UI.
export default function CommandPalette({ commands }) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [activeIdx, setActiveIdx] = useState(0)
  const inputRef = useRef(null)

  useEffect(() => {
    function onKey(e) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setOpen((o) => !o)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    if (open) {
      setQuery('')
      setActiveIdx(0)
      setTimeout(() => inputRef.current?.focus(), 0)
    }
  }, [open])

  const filtered = query
    ? commands.filter((c) => c.label.toLowerCase().includes(query.toLowerCase()))
    : commands
  const shown = filtered.slice(0, 8)

  function run(c) {
    if (!c) return
    c.action()
    setOpen(false)
  }

  function onKeyDown(e) {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActiveIdx((i) => Math.min(i + 1, shown.length - 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActiveIdx((i) => Math.max(i - 1, 0)) }
    else if (e.key === 'Enter') { e.preventDefault(); run(shown[activeIdx]) }
    else if (e.key === 'Escape') { setOpen(false) }
  }

  if (!open) return null

  return (
    <div className="fixed inset-0 bg-black/50 flex items-start justify-center pt-32 z-50 animate-fade-in" onClick={() => setOpen(false)}>
      <div className="w-[480px] app-card overflow-hidden" onClick={(e) => e.stopPropagation()}>
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => { setQuery(e.target.value); setActiveIdx(0) }}
          onKeyDown={onKeyDown}
          placeholder="Type a command… (New, Save, Export, Preview, jump to a step…)"
          className="w-full px-4 py-3.5 bg-transparent text-sm border-b border-surface-border focus:outline-none"
        />
        <div className="max-h-80 overflow-y-auto py-1.5">
          {shown.length === 0 && <div className="px-4 py-3 text-sm text-text-dim">No matching commands.</div>}
          {shown.map((c, i) => (
            <button
              key={c.id}
              onMouseEnter={() => setActiveIdx(i)}
              onClick={() => run(c)}
              className={`w-full text-left px-4 py-2 text-sm flex items-center justify-between transition-colors ${
                i === activeIdx ? 'bg-accent text-white' : 'text-text-hi hover:bg-surface-2'
              }`}
            >
              <span className="truncate">{c.label}</span>
              {c.hint && <span className={`text-xs shrink-0 ml-3 ${i === activeIdx ? 'text-white/70' : 'text-text-dim'}`}>{c.hint}</span>}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
