import { useAppStore } from '../lib/store.js'

// The document's actual cover page (Lesson/Demo/Title, then the Objective/Tools/Prerequisites
// callout box), lived in the right-side Settings panel before -- now it's a real, deletable
// slide in the step list itself, matching the reference doc's own layout, edited with plain
// text boxes right where you'll see it in the exported document.
export default function TitleSlide() {
  const meta = useAppStore((s) => s.meta)
  const updateMeta = useAppStore((s) => s.updateMeta)

  const fieldClass = 'bg-transparent text-center focus:outline-none border-b border-transparent hover:border-surface-border focus:border-accent transition-colors px-2 py-1'
  // One snapshot per "click into this field and start typing" session, not per keystroke.
  const onFieldFocus = () => useAppStore.getState().pushUndoSnapshot('edit title page')

  return (
    <div className="flex-1 min-h-0 overflow-y-auto app-card mx-4 mb-4">
      <div className="max-w-2xl mx-auto px-10 py-12 space-y-8">
        <div className="flex items-center justify-center gap-3">
          <input
            value={meta.less || ''}
            onChange={(e) => updateMeta({ less: e.target.value })}
            onFocus={onFieldFocus}
            placeholder="Lesson 01"
            className={`${fieldClass} text-lg font-bold text-text-hi w-40`}
          />
          <input
            value={meta.demo || ''}
            onChange={(e) => updateMeta({ demo: e.target.value })}
            onFocus={onFieldFocus}
            placeholder="Demo 01"
            className={`${fieldClass} text-lg font-bold text-text-hi w-40`}
          />
        </div>
        <input
          value={meta.title || ''}
          onChange={(e) => updateMeta({ title: e.target.value })}
          onFocus={onFieldFocus}
          placeholder="Document Title"
          className={`${fieldClass} w-full text-base font-semibold text-text-hi`}
        />

        <div className="rounded-xl border border-surface-border p-5 space-y-4">
          {[
            ['Objective', 'obj', 3],
            ['Tools', 'tool', 2],
            ['Prerequisites', 'pre', 2],
          ].map(([label, key, rows]) => (
            <div key={key}>
              <label className="block text-xs font-semibold text-text-dim mb-1">{label}</label>
              <textarea
                value={meta[key] || ''}
                onChange={(e) => updateMeta({ [key]: e.target.value })}
                onFocus={onFieldFocus}
                rows={rows}
                className="w-full resize-none rounded-lg bg-surface-2 border border-surface-border px-3 py-2 text-sm text-text-hi focus:outline-none focus:border-accent transition-colors"
              />
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
