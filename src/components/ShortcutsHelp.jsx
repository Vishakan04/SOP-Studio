const SHORTCUTS = [
  ['Ctrl / Cmd + K', 'Open the command palette'],
  ['?', 'Show this shortcuts help'],
  ['F8 (configurable in Settings)', 'Capture a screenshot'],
  ['Drag a step in the sidebar', 'Reorder it'],
  ['Esc', 'Close the open dialog'],
]

export default function ShortcutsHelp({ open, onClose }) {
  if (!open) return null
  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 animate-fade-in" onClick={onClose}>
      <div className="w-96 app-card p-5" onClick={(e) => e.stopPropagation()}>
        <h2 className="text-base font-semibold mb-4">Keyboard Shortcuts</h2>
        <div className="space-y-2.5">
          {SHORTCUTS.map(([key, desc]) => (
            <div key={key} className="flex items-center justify-between gap-4 text-sm">
              <span className="text-text-mid">{desc}</span>
              <kbd className="px-2 py-1 rounded-md bg-surface-2 border border-surface-border text-xs text-text-hi whitespace-nowrap">{key}</kbd>
            </div>
          ))}
        </div>
        <button onClick={onClose} className="mt-5 w-full h-9 rounded-lg bg-surface-2 hover:bg-surface-border text-sm transition-colors">Close</button>
      </div>
    </div>
  )
}
