import { useAppStore } from '../lib/store.js'

// Code/Note steps are plain multi-line text -- unlike the image caption's rich contentEditable
// (CaptionBar), both exporters already read s.caption raw for these two types (see
// docx-export.js's codeBox/calloutBox and pdf-export.js's code/calloutBox branches), so a plain
// <textarea> is the right fit here: real Enter/newlines, no HTML sanitization surface, and it
// scrolls natively once content is taller than the box. The box itself is sized to a rough
// printed-page aspect ratio so what you see here roughly matches one page of the export.
export default function BlockEditor({ step, index }) {
  const updateStep = useAppStore((s) => s.updateStep)
  const isCode = step.type === 'code'

  function onFocus() {
    useAppStore.getState().pushUndoSnapshot(`edit ${isCode ? 'code block' : 'note'}`)
  }

  function onChange(e) {
    updateStep(index, { caption: e.target.value })
  }

  return (
    <div className="flex-1 min-h-0 app-card overflow-hidden mx-4 mb-4 flex items-center justify-center p-6">
      <div
        className={`w-full max-w-3xl h-full flex flex-col rounded-xl overflow-hidden ${
          isCode ? 'bg-[#0d0f13] border border-surface-border' : 'bg-white border-2 border-black'
        }`}
        style={{ aspectRatio: '8.5 / 11', maxHeight: '100%' }}
      >
        {!isCode && (
          <div className="shrink-0 px-5 pt-4 pb-1 text-xs font-semibold text-[#404040] uppercase tracking-wide">
            Note
          </div>
        )}
        <textarea
          value={step.caption || ''}
          onFocus={onFocus}
          onChange={onChange}
          placeholder={isCode ? "print('Code')" : 'At this stage, ...'}
          spellCheck={false}
          className={`flex-1 min-h-0 w-full resize-none border-none outline-none bg-transparent px-5 py-4 text-sm leading-relaxed overflow-y-auto ${
            isCode ? 'font-mono text-[#d4d4d8]' : 'text-[#404040]'
          }`}
        />
      </div>
    </div>
  )
}
