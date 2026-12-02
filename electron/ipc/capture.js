import { desktopCapturer, screen } from 'electron'
import fs from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'
import { randomUUID } from 'node:crypto'

// `source`, when given, is the {sourceId, type, displayId, region} the user picked when they
// started this recording session (see recording.js#listSources / SourcePickerDialog) -- every
// screenshot for the rest of the session gets scoped to it. Omitted entirely for hotkey-presses
// taken outside an active recording, which keeps the old cursor-nearest-display auto-pick
// behavior.
export async function captureScreenshot(screenshotsDir, source, captureContext = {}) {
  const cursor = captureContext?.cursor && Number.isFinite(captureContext.cursor.x) && Number.isFinite(captureContext.cursor.y)
    ? captureContext.cursor : screen.getCursorScreenPoint()
  let display = null
  if (source?.type === 'screen' && source.displayId) {
    display = screen.getAllDisplays().find((d) => String(d.id) === String(source.displayId))
    if (!display) throw new Error('The selected screen is no longer available.')
  }
  if (!display) display = screen.getDisplayNearestPoint(cursor)

  // desktopCapturer's thumbnailSize is NOT a clamp -- requesting larger than native resolution
  // upscales (blurry, wastes disk). Request the display's own true pixel size (DIP bounds *
  // scaleFactor) so we get a native, unscaled capture.
  const nativeWidth = Math.round(display.bounds.width * display.scaleFactor)
  const nativeHeight = Math.round(display.bounds.height * display.scaleFactor)

  const wantWindow = source?.type === 'window' || source?.type === 'browserPage'
  const types = wantWindow ? ['window'] : ['screen']
  // Use the selected window's current physical bounds when available. Asking Chromium for a
  // large size on every open window wastes considerable memory during frequent captures.
  const bounds = captureContext?.windowBounds
  const thumbnailSize = wantWindow ? {
    width: Number.isFinite(bounds?.width) ? Math.min(3840, Math.max(1, Math.ceil(bounds.width))) : 2560,
    height: Number.isFinite(bounds?.height) ? Math.min(2400, Math.max(1, Math.ceil(bounds.height))) : 1600,
  } : { width: nativeWidth, height: nativeHeight }

  const sources = await desktopCapturer.getSources({ types, thumbnailSize })
  if (!sources.length) throw new Error('No screen source available to capture.')

  const picked = source?.sourceId
    ? sources.find((s) => s.id === source.sourceId)
    : sources.find((s) => s.display_id && String(display.id) === s.display_id) || sources[0]
  if (!picked) throw new Error('The selected window or screen is no longer available.')

  let png = picked.thumbnail.toPNG()
  let size = picked.thumbnail.getSize()

  // Cursor position relative to the captured frame, normalized 0-1, used to auto-place the
  // highlight box. A focused window's native bounds give the matching physical-pixel origin.
  let relX
  let relY
  if (wantWindow) {
    const bounds = captureContext?.windowBounds
    const point = captureContext?.cursorPx
    if (bounds && point && [bounds.x, bounds.y, bounds.width, bounds.height, point.x, point.y].every(Number.isFinite) && bounds.width > 0 && bounds.height > 0) {
      relX = Math.min(1, Math.max(0, (point.x - bounds.x) / bounds.width))
      relY = Math.min(1, Math.max(0, (point.y - bounds.y) / bounds.height))
    } else {
      relX = 0.5
      relY = 0.5
    }
  } else {
    relX = (cursor.x - display.bounds.x) / display.bounds.width
    relY = (cursor.y - display.bounds.y) / display.bounds.height
  }

  if (source?.region) {
    const { x1, y1, x2, y2 } = source.region
    const left = Math.max(0, Math.floor(x1 * size.width))
    const top = Math.max(0, Math.floor(y1 * size.height))
    const right = Math.min(size.width, Math.ceil(x2 * size.width))
    const bottom = Math.min(size.height, Math.ceil(y2 * size.height))
    const width = Math.max(1, right - left)
    const height = Math.max(1, bottom - top)
    png = await sharp(png).extract({ left, top, width, height }).png().toBuffer()

    if (relX >= x1 && relX <= x2 && relY >= y1 && relY <= y2) {
      relX = (relX - x1) / (x2 - x1)
      relY = (relY - y1) / (y2 - y1)
    } else {
      relX = 0.5
      relY = 0.5
    }
    size = { width, height }
  }

  const filename = `shot_${Date.now()}_${randomUUID()}.png`
  const filePath = path.join(screenshotsDir, filename)
  await fs.mkdir(screenshotsDir, { recursive: true })
  await fs.writeFile(filePath, png)

  return { filePath, width: size.width, height: size.height, relX, relY }
}
