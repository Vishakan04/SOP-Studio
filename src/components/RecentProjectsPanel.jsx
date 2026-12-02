import { useEffect, useState } from 'react'
import { useAppStore } from '../lib/store.js'
import { toast, showConfirm } from '../lib/ui.js'

function timeAgo(ts) {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000))
  if (s < 60) return 'just now'
  const m = Math.round(s / 60)
  if (m < 60) return `${m}m ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h}h ago`
  const d = Math.round(h / 24)
  if (d < 30) return `${d}d ago`
  return `${Math.round(d / 30)}mo ago`
}

function folderNameOf(projectPath) {
  return projectPath.split(/[\\/]/).filter(Boolean).pop() || projectPath
}

function fileIcon(name) {
  const lower = name.toLowerCase()
  if (lower.endsWith('.sop') || lower.endsWith('.json')) return '📋'
  if (lower.endsWith('.docx')) return '📄'
  if (lower.endsWith('.pdf')) return '📕'
  return '🌐'
}

function isProjectManifest(filename) {
  const lower = filename.toLowerCase()
  return lower.endsWith('.sop') || lower.endsWith('.json')
}

// Mirrors SettingsPanel's right-edge tab + slide-in panel, but on the left: a quick way back
// into any project this machine has touched, without hunting through the OS file picker for
// a folder you already know you've used before. Each row shows just the folder name -- the
// small arrow reveals Delete / Open File Location / a peek at the files actually inside.
export default function RecentProjectsPanel() {
  const setProject = useAppStore((s) => s.setProject)
  const currentProjectPath = useAppStore((s) => s.projectPath)

  const [open, setOpen] = useState(false)
  const [recents, setRecents] = useState([])
  const [loadingPath, setLoadingPath] = useState(null)
  const [expandedPath, setExpandedPath] = useState(null) // which row's arrow-menu is open
  const [filesByPath, setFilesByPath] = useState({}) // projectPath -> [filenames] once fetched
  const [filesOpenPath, setFilesOpenPath] = useState(null) // which row's file list is showing

  function refresh() {
    window.sop.getRecentProjects().then(setRecents)
  }

  async function saveCurrentProject() {
    const { projectPath, meta, steps, nextShotSeq, history } = useAppStore.getState()
    if (projectPath) await window.sop.saveProject(projectPath, { meta, steps, nextShotSeq, history })
  }

  useEffect(() => {
    refresh()
  }, [])

  useEffect(() => {
    if (open) refresh()
    else { setExpandedPath(null); setFilesOpenPath(null) }
  }, [open])

  async function onOpenProject(entry) {
    setLoadingPath(entry.projectPath)
    try { await saveCurrentProject() }
    catch (err) {
      toast(`Save the current project before switching: ${err.message || err}`)
      setLoadingPath(null)
      return
    }
    try {
      const data = await window.sop.loadProject(entry.manifestPath)
      setProject(data)
      setOpen(false)
    } catch {
      const remove = await showConfirm(`Couldn't open "${folderNameOf(entry.projectPath)}" -- it may have been moved or deleted.\n\nRemove it from this list?`, { confirmLabel: 'Remove', danger: true })
      if (remove) {
        await window.sop.removeRecentProject(entry.projectPath)
        refresh()
      }
    } finally {
      setLoadingPath(null)
    }
  }

  async function onDelete(e, entry) {
    e.stopPropagation()
    if (!(await showConfirm(`Remove "${folderNameOf(entry.projectPath)}" from Recent Projects?\n\nThis only removes it from this list -- the folder on disk is untouched.`, { confirmLabel: 'Remove', danger: true }))) return
    await window.sop.removeRecentProject(entry.projectPath)
    refresh()
  }

  function onOpenLocation(e, entry) {
    e.stopPropagation()
    window.sop.openPath(entry.projectPath)
  }

  async function onToggleFiles(e, entry) {
    e.stopPropagation()
    const path = entry.projectPath
    if (filesOpenPath === path) { setFilesOpenPath(null); return }
    setFilesOpenPath(path)
    if (!filesByPath[path]) {
      const files = await window.sop.listProjectFiles(path)
      setFilesByPath((prev) => ({ ...prev, [path]: files }))
    }
  }

  async function onOpenFile(e, entry, filename) {
    e.stopPropagation()
    const filePath = `${entry.projectPath}\\${filename}`
    if (isProjectManifest(filename)) {
      setLoadingPath(entry.projectPath)
      try {
        await saveCurrentProject()
        const data = await window.sop.loadProject(filePath)
        setProject(data)
        setOpen(false)
      } catch (err) {
        toast(`Couldn't open project: ${err.message || err}`)
      } finally {
        setLoadingPath(null)
      }
    } else {
      window.sop.openPath(filePath)
    }
  }

  return (
    <>
      {/* Edge tab -- always visible, opens/closes the panel */}
      <button
        onClick={() => setOpen((o) => !o)}
        title="Recent projects"
        className="fixed top-1/2 -translate-y-1/2 z-40 w-8 h-20 rounded-r-xl bg-surface-2 border border-l-0 border-surface-border
          flex items-center justify-center text-text-mid hover:bg-surface-1 hover:text-accent hover:w-9 transition-all duration-200"
        style={{ left: open ? 336 : 16 }}
      >
        <span className="text-lg">{open ? '‹' : '🕓'}</span>
      </button>

      {/* Slide-in panel */}
      <div
        className={`fixed top-4 left-4 h-[calc(100%-2rem)] w-[320px] app-card overflow-hidden z-30
          transition-transform duration-300 ease-out flex flex-col ${open ? 'translate-x-0' : '-translate-x-[calc(100%+1rem)]'}`}
      >
        <div className="p-5 pb-3 border-b border-surface-border shrink-0">
          <h2 className="text-base font-semibold">Recent Projects</h2>
          <p className="text-xs text-text-dim mt-1">Every project folder you've saved or opened on this machine.</p>
        </div>

        <div className="flex-1 overflow-y-auto p-3 space-y-1">
          {recents.length === 0 && (
            <div className="text-center text-text-dim text-sm mt-10 px-4">
              Nothing here yet. Projects appear as soon as you save or load one.
            </div>
          )}
          {recents.map((entry) => {
            const isExpanded = expandedPath === entry.projectPath
            const isFilesOpen = filesOpenPath === entry.projectPath
            const files = filesByPath[entry.projectPath]
            return (
              <div
                key={entry.projectPath}
                className={`rounded-lg border transition-colors ${
                  entry.projectPath === currentProjectPath
                    ? 'bg-accent/15 border-accent'
                    : 'bg-transparent border-transparent hover:bg-surface-2'
                }`}
              >
                <div onClick={() => onOpenProject(entry)} className="flex items-center gap-2 px-3 py-2.5 cursor-pointer">
                  <div className="flex-1 min-w-0">
                    <div className="text-sm text-text-hi truncate font-medium">{folderNameOf(entry.projectPath)}</div>
                    <div className="text-xs text-text-dim mt-0.5">
                      {loadingPath === entry.projectPath ? 'Opening…' : timeAgo(entry.lastOpened)}
                    </div>
                  </div>
                  <button
                    onClick={(e) => { e.stopPropagation(); setExpandedPath(isExpanded ? null : entry.projectPath) }}
                    title="More options"
                    className={`shrink-0 w-6 h-6 rounded-md flex items-center justify-center text-text-dim hover:text-text-hi hover:bg-surface-border transition-colors ${isExpanded ? 'text-accent' : ''}`}
                  >
                    <span className={`inline-block transition-transform ${isExpanded ? 'rotate-90' : ''}`}>▸</span>
                  </button>
                </div>

                {isExpanded && (
                  <div className="px-3 pb-2.5 space-y-1 animate-fade-in">
                    <div className="flex gap-1.5">
                      <button
                        onClick={(e) => onDelete(e, entry)}
                        className="flex-1 h-7 rounded-md bg-surface-2 hover:bg-danger hover:text-white text-xs text-text-mid transition-colors"
                      >
                        🗑 Delete
                      </button>
                      <button
                        onClick={(e) => onOpenLocation(e, entry)}
                        className="flex-1 h-7 rounded-md bg-surface-2 hover:bg-surface-border text-xs text-text-mid transition-colors"
                      >
                        📂 Open Location
                      </button>
                    </div>
                    <button
                      onClick={(e) => onToggleFiles(e, entry)}
                      className="w-full text-left text-xs text-accent hover:underline px-0.5"
                    >
                      {isFilesOpen ? '▾' : '▸'} Files in this project
                    </button>
                    {isFilesOpen && (
                      <div className="rounded-md bg-surface-2 overflow-hidden">
                        {files == null && <div className="px-2.5 py-2 text-xs text-text-dim">Loading…</div>}
                        {files?.length === 0 && <div className="px-2.5 py-2 text-xs text-text-dim">No project.sop or exported documents here yet.</div>}
                        {files?.map((f) => (
                          <button
                            key={f}
                            onClick={(e) => onOpenFile(e, entry, f)}
                            className="w-full text-left px-2.5 py-1.5 text-xs text-text-mid hover:bg-surface-1 hover:text-text-hi truncate flex items-center gap-1.5"
                          >
                            <span>{fileIcon(f)}</span>
                            <span className="truncate">{f}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>
    </>
  )
}
