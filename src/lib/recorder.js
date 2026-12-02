// Wraps desktopCapturer + getUserMedia + MediaRecorder. The main process hands us a specific
// screen sourceId (electron/ipc/recording.js), so getUserMedia here targets that source
// directly via the legacy `mandatory` chromeMediaSource constraint -- Chromium's normal
// screen-share picker UI never appears, which is what "record silently" requires.
// This is a rough proxy of the session, not the deliverable -- the actual screenshots that go
// into the exported doc are captured separately at full native resolution (capture.js), so
// this can stay cheap without touching document quality at all.
//
// "native: true" tiers deliberately do NOT pass a resolution cap below the display's real
// pixel size -- capping at a fixed number like 1920x1200 silently downscaled anyone on a
// 1440p/4K screen, which is what made the old "High" tier look blocky. Screen content (crisp
// UI text) also needs much higher bitrate than natural video to avoid looking smeared, hence
// the bump across every tier.
const QUALITY_PRESETS = {
  low: { maxWidth: 1280, maxHeight: 800, maxFrameRate: 8, videoBitsPerSecond: 1_500_000 },
  medium: { maxWidth: 1600, maxHeight: 1000, maxFrameRate: 12, videoBitsPerSecond: 3_000_000 },
  high: { native: true, maxFrameRate: 20, videoBitsPerSecond: 6_000_000 },
  ultra: { native: true, maxFrameRate: 30, videoBitsPerSecond: 10_000_000 },
}

let recorder = null
let stream = null
let recordStream = null
let cropVideo = null
let cropTimer = null
let preparedBrowserStream = null
let chunkWriteChain = Promise.resolve()
let chunkError = null
let queuedBytes = 0
const MAX_QUEUED_BYTES = 64 * 1024 * 1024

export function prepareBrowserPageStream() {
  if (preparedBrowserStream) return preparedBrowserStream
  // Call during the source picker's click gesture. getDisplayMedia requires user activation.
  preparedBrowserStream = navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
  preparedBrowserStream.catch(() => {})
  return preparedBrowserStream
}

export async function cancelPreparedBrowserPageStream() {
  const pending = preparedBrowserStream
  preparedBrowserStream = null
  const pendingStream = await pending?.catch(() => null)
  pendingStream?.getTracks().forEach((track) => track.stop())
}

function cleanupCapture() {
  if (cropTimer) clearTimeout(cropTimer)
  cropTimer = null
  recordStream?.getTracks().forEach((track) => track.stop())
  if (recordStream !== stream) stream?.getTracks().forEach((track) => track.stop())
  cropVideo?.pause()
  if (cropVideo) cropVideo.srcObject = null
  cropVideo = null
  recordStream = null
  stream = null
}

async function cropRecordingToRegion(region, frameRate) {
  const { x1, y1, x2, y2 } = region
  if (![x1, y1, x2, y2].every(Number.isFinite) || x1 < 0 || y1 < 0 || x2 > 1 || y2 > 1 || x2 - x1 < 0.02 || y2 - y1 < 0.02) {
    throw new Error('Choose a valid recording region.')
  }
  cropVideo = document.createElement('video')
  cropVideo.srcObject = stream
  cropVideo.muted = true
  cropVideo.playsInline = true
  await cropVideo.play()
  if (!cropVideo.videoWidth || !cropVideo.videoHeight) throw new Error('The selected source did not provide video frames.')
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(2, Math.round(cropVideo.videoWidth * (x2 - x1)))
  canvas.height = Math.max(2, Math.round(cropVideo.videoHeight * (y2 - y1)))
  const context = canvas.getContext('2d', { alpha: false })
  if (!context) throw new Error('Could not initialize region recording.')
  const draw = () => {
    if (!cropVideo) return
    if (cropVideo.readyState >= 2) {
      context.drawImage(cropVideo,
        x1 * cropVideo.videoWidth, y1 * cropVideo.videoHeight,
        (x2 - x1) * cropVideo.videoWidth, (y2 - y1) * cropVideo.videoHeight,
        0, 0, canvas.width, canvas.height)
    }
    cropTimer = setTimeout(draw, 1000 / frameRate)
  }
  draw()
  return canvas.captureStream(frameRate)
}

export async function beginScreenRecording(sourceId, screenInfo = {}) {
  const cfg = await window.sop.getConfig()
  const preset = QUALITY_PRESETS[cfg.recordingQuality] || QUALITY_PRESETS.low
  const maxWidth = preset.native ? (screenInfo.nativeWidth || 1920) : preset.maxWidth
  const maxHeight = preset.native ? (screenInfo.nativeHeight || 1080) : preset.maxHeight

  if (screenInfo.sourceType === 'browserPage') {
    if (!preparedBrowserStream) throw new Error('Select the browser page again to grant recording access.')
    const pending = preparedBrowserStream
    preparedBrowserStream = null
    stream = await pending
  } else {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        mandatory: {
          chromeMediaSource: 'desktop',
          chromeMediaSourceId: sourceId,
          maxWidth,
          maxHeight,
          maxFrameRate: preset.maxFrameRate,
        },
      },
    })
  }
  try {
    recordStream = screenInfo.region ? await cropRecordingToRegion(screenInfo.region, preset.maxFrameRate) : stream
    recorder = new MediaRecorder(recordStream, { mimeType: 'video/webm;codecs=vp8', videoBitsPerSecond: preset.videoBitsPerSecond })
  } catch (err) {
    cleanupCapture()
    throw err
  }
  chunkWriteChain = Promise.resolve()
  chunkError = null
  queuedBytes = 0
  recorder.onerror = (event) => { chunkError ||= event.error || new Error('Screen recording failed.') }
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) {
      if (chunkError) return
      if (queuedBytes + e.data.size > MAX_QUEUED_BYTES) {
        chunkError = new Error('Recording data could not be saved fast enough. Check available disk space.')
        return
      }
      queuedBytes += e.data.size
      // MediaRecorder does not wait for async event listeners. Queue each conversion and IPC
      // write, then drain this queue before the main process closes the recording file.
      chunkWriteChain = chunkWriteChain.then(async () => {
        const buf = await e.data.arrayBuffer()
        await window.sop.appendVideoChunk(buf)
      }).catch((error) => { chunkError ||= error }).finally(() => { queuedBytes -= e.data.size })
    }
  }
  try {
    recorder.start(2000) // 2s timeslices, appended to disk incrementally
  } catch (err) {
    cleanupCapture()
    recorder = null
    throw err
  }
}

export function pauseScreenRecording() {
  if (recorder && recorder.state === 'recording') recorder.pause()
}

export function resumeScreenRecording() {
  if (recorder && recorder.state === 'paused') recorder.resume()
}

export function stopScreenRecording() {
  return new Promise((resolve, reject) => {
    if (!recorder) return resolve()
    const finish = async () => {
      await chunkWriteChain
      cleanupCapture()
      recorder = null
      if (chunkError) reject(chunkError)
      else resolve()
    }
    recorder.onstop = finish
    if (recorder.state === 'inactive') { finish(); return }
    try { recorder.stop() } catch (err) {
      cleanupCapture()
      recorder = null
      reject(err)
    }
  })
}

export function isRecordingActive() {
  return !!recorder
}
