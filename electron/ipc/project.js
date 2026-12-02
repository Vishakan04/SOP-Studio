import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { sanitizeCaptionHtml } from '../../src/lib/richCaption.js'

const saveQueues = new Map()

function slugify(s) {
  return String(s || '').replace(/[^a-z0-9]+/gi, '_').replace(/^_+|_+$/g, '') || 'Untitled'
}

export async function createProject(rootDir, meta) {
  const folderName = `${slugify(meta.less)}_${slugify(meta.demo)}`
  let projectPath
  for (let suffix = 0; ; suffix++) {
    const name = suffix ? `${folderName}_${suffix + 1}` : folderName
    projectPath = path.join(rootDir, name)
    try { await fs.mkdir(projectPath); break }
    catch (err) { if (err.code !== 'EEXIST') throw err }
  }
  const screenshotsDir = path.join(projectPath, 'Files', 'Screenshots')
  await fs.mkdir(screenshotsDir, { recursive: true })
  return { projectPath, screenshotsDir }
}

// .sop is just this same JSON manifest under a name that reads as "an SOP Studio project"
// instead of a generic .json -- loadProject below still opens an older project.json untouched,
// so nothing already saved needs migrating.
export function saveProject(projectPath, { meta, steps, nextShotSeq, history }) {
  const manifestPath = path.join(projectPath, 'project.sop')
  const data = {
    meta,
    steps: steps.map(({ history: _history, ...rest }) => rest),
    nextShotSeq: nextShotSeq || 1,
    // Reorder log (Sidebar's 🕐 History panel) -- persisted so it survives a reload instead of
    // resetting to empty every time a project is opened.
    history: Array.isArray(history) ? history : [],
  }
  const previous = saveQueues.get(manifestPath) || Promise.resolve()
  const save = previous.catch(() => {}).then(async () => {
    const tempPath = path.join(projectPath, `.project-${process.pid}-${randomUUID()}.tmp`)
    try {
      await fs.writeFile(tempPath, JSON.stringify(data), 'utf-8')
      await fs.rename(tempPath, manifestPath)
      return manifestPath
    } finally {
      await fs.unlink(tempPath).catch(() => {})
    }
  })
  saveQueues.set(manifestPath, save)
  save.finally(() => { if (saveQueues.get(manifestPath) === save) saveQueues.delete(manifestPath) }).catch(() => {})
  return save
}

export async function loadProject(manifestPath) {
  const stat = await fs.stat(manifestPath)
  if (stat.size > 20 * 1024 * 1024) throw new Error('Project file is too large to open safely.')
  const raw = await fs.readFile(manifestPath, 'utf-8')
  const data = JSON.parse(raw)
  if (!data || typeof data !== 'object') throw new Error('Invalid project file.')
  const projectPath = path.dirname(manifestPath)
  const screenshotsDir = path.join(projectPath, 'Files', 'Screenshots')
  const inputSteps = Array.isArray(data.steps) ? data.steps : (Array.isArray(data) ? data : [])
  if (inputSteps.length > 5000) throw new Error('Project contains too many steps.')
  const clamp = (n) => Math.min(1, Math.max(0, n))
  const steps = []
  for (const original of inputSteps) {
    if (!original || !['title', 'header', 'image', 'note', 'code'].includes(original.type)) {
      throw new Error('Project contains an invalid step.')
    }
    const step = { ...original }
    step.caption = String(step.caption || '').slice(0, 100000)
    if (step.type === 'image') {
      step.caption = sanitizeCaptionHtml(step.caption)
      if (step.imgPath) {
        if (typeof step.imgPath !== 'string' || path.extname(step.imgPath).toLowerCase() !== '.png') {
          throw new Error('Project contains an invalid image path.')
        }
        // Projects copied to a new folder keep working when their screenshots moved with them.
        step.imgPath = path.join(screenshotsDir, path.basename(step.imgPath))
        await fs.access(step.imgPath)
      }
      step.annotations = (Array.isArray(step.annotations) ? step.annotations : []).slice(0, 1000)
        .filter((a) => a && ['box', 'blur'].includes(a.type) &&
          [a.x1, a.y1, a.x2, a.y2].every(Number.isFinite))
        .map((a) => ({
          type: a.type,
          x1: clamp(a.x1), y1: clamp(a.y1), x2: clamp(a.x2), y2: clamp(a.y2),
          ...(a.type === 'box' ? { color: /^#[0-9a-f]{6}$/i.test(a.color) ? a.color : '#F79646' } : {}),
        }))
      step.border = !!step.border
    }
    steps.push(step)
  }
  // Older project.json files predate shotSeq -- derive a safe starting counter from whatever
  // the highest already-assigned shotSeq is, so it never collides with an existing screenshot.
  const highestExisting = steps.reduce((max, s) =>
    Math.max(max, Number.isSafeInteger(s.shotSeq) && s.shotSeq > 0 ? s.shotSeq : 0), 0)
  return {
    projectPath,
    screenshotsDir,
    meta: Object.fromEntries(Object.entries(data.meta && typeof data.meta === 'object' ? data.meta : {})
      .filter(([key]) => ['less', 'demo', 'title', 'obj', 'tool', 'pre'].includes(key))
      .map(([key, value]) => [key, String(value || '').slice(0, 5000)])),
    steps,
    nextShotSeq: Number.isSafeInteger(data.nextShotSeq) && data.nextShotSeq > highestExisting
      ? data.nextShotSeq : highestExisting + 1,
    // Older project.json/project.sop files predate this field -- default to empty, not missing.
    history: Array.isArray(data.history) ? data.history.slice(0, 100) : [],
  }
}
