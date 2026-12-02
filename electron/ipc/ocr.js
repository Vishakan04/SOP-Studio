import path from 'node:path'
import { app } from 'electron'
import sharp from 'sharp'
import { createWorker } from 'tesseract.js'

// Real, local OCR -- not a vision-model guess. The trained language data ships inside the
// app (electron/tessdata, added to extraResources in package.json) with langPath/gzip:false
// pointed straight at it, so this never touches the network, in dev or packaged.
function tessdataDir() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'tessdata')
    : path.join(app.getAppPath(), 'electron', 'tessdata')
}

let workerPromise = null
let ocrQueue = Promise.resolve()
let pendingReads = 0
let idleTimer = null
function getWorker() {
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null }
  if (!workerPromise) {
    const langPath = tessdataDir()
    // The trained data is bundled with the app. Read it directly and never try to write a
    // cache beside the installed resources (which can be read-only on managed PCs).
    workerPromise = createWorker('eng', 1, { langPath, cachePath: langPath, cacheMethod: 'readOnly', gzip: false })
      .catch((err) => {
        workerPromise = null // allow the next OCR attempt to retry initialization
        throw err
      })
  }
  return workerPromise
}

// A tiny fixed padding (not the generous one ai.js uses) -- the user is drawing the exact
// region they want read, this just avoids clipping antialiased glyph edges at the border.
async function recognizeNow(imgPath, box) {
  const meta = await sharp(imgPath).metadata()
  const w = meta.width, h = meta.height
  const clamp = (n) => Math.min(1, Math.max(0, n))
  const x1n = clamp(Math.min(box.x1, box.x2)), x2n = clamp(Math.max(box.x1, box.x2))
  const y1n = clamp(Math.min(box.y1, box.y2)), y2n = clamp(Math.max(box.y1, box.y2))
  const pad = 4
  const left = Math.max(0, Math.round(x1n * w) - pad)
  const top = Math.max(0, Math.round(y1n * h) - pad)
  const right = Math.min(w, Math.round(x2n * w) + pad)
  const bottom = Math.min(h, Math.round(y2n * h) + pad)
  const cropW = right - left, cropH = bottom - top
  if (cropW < 4 || cropH < 4) return ''

  // Tesseract reads small screenshot text more reliably upscaled -- 2x is a solid default for
  // typical UI font sizes without over-blurring on interpolation.
  const buffer = await sharp(imgPath)
    .extract({ left, top, width: cropW, height: cropH })
    .resize({ width: cropW * 2, height: cropH * 2 })
    .grayscale()
    .png()
    .toBuffer()

  const worker = await getWorker()
  try {
    const { data: { text } } = await worker.recognize(buffer)
    return text.trim()
  } catch (error) {
    workerPromise = null
    await worker.terminate().catch(() => {})
    throw error
  } finally {
    if (workerPromise) {
      idleTimer = setTimeout(() => {
        const oldWorker = workerPromise
        workerPromise = null
        idleTimer = null
        oldWorker?.then((instance) => instance.terminate()).catch(() => {})
      }, 120000)
      idleTimer.unref?.()
    }
  }
}

export function recognizeRegion(imgPath, box) {
  if (pendingReads >= 2) return Promise.reject(new Error('OCR is busy. Try again in a moment.'))
  pendingReads += 1
  const read = ocrQueue.then(() => recognizeNow(imgPath, box))
  ocrQueue = read.catch(() => {}).finally(() => { pendingReads -= 1 })
  return read
}
