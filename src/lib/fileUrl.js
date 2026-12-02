// The editor needs a full screenshot, but the sidebar only needs a tiny preview. Loading every
// full-resolution PNG into the sidebar used to retain hundreds of megabytes of base64 strings.
const cache = new Map()
const versions = new Map()
const MAX_FULL = 3
const MAX_THUMB = 200
const MAX_PARALLEL_THUMBS = 4
const thumbnailQueue = []
let activeThumbnails = 0

function runThumbnailQueue() {
  while (activeThumbnails < MAX_PARALLEL_THUMBS && thumbnailQueue.length) {
    const { path, resolve, reject } = thumbnailQueue.shift()
    activeThumbnails += 1
    window.sop.readImageThumbnailDataUrl(path).then(resolve, reject).finally(() => {
      activeThumbnails -= 1
      runThumbnailQueue()
    })
  }
}

function readThumbnail(path) {
  return new Promise((resolve, reject) => {
    thumbnailQueue.push({ path, resolve, reject })
    runThumbnailQueue()
  })
}

function trimCache(prefix, limit) {
  const keys = [...cache.keys()].filter((key) => key.startsWith(prefix))
  for (let i = 0; i < keys.length - limit; i++) cache.delete(keys[i])
}

export function fileUrl(path, { thumbnail = false } = {}) {
  if (!path) return Promise.resolve(null)
  const version = versions.get(path) || 0
  const prefix = thumbnail ? 'thumb:' : 'full:'
  const key = `${prefix}${path}::${version}`
  if (cache.has(key)) {
    const promise = cache.get(key)
    cache.delete(key)
    cache.set(key, promise) // recently used images stay in the small cache
    return promise
  }
  const promise = (thumbnail ? readThumbnail(path) : window.sop.readImageDataUrl(path))
    .catch(() => { cache.delete(key); return null })
  cache.set(key, promise)
  promise.then(() => trimCache(prefix, thumbnail ? MAX_THUMB : MAX_FULL))
  return promise
}

export function bustFileUrlCache(path) {
  versions.set(path, (versions.get(path) || 0) + 1)
  for (const key of cache.keys()) {
    if (key.startsWith(`full:${path}::`) || key.startsWith(`thumb:${path}::`)) cache.delete(key)
  }
}
