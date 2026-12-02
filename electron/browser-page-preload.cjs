const { ipcRenderer } = require('electron')

let pending = null
let pendingData = null

function flushPending() {
  if (pending) clearTimeout(pending)
  pending = null
  if (!pendingData) return
  ipcRenderer.send('browserPage:typed', pendingData)
  pendingData = null
}

function readableField(target) {
  const field = target?.closest?.('input, textarea, [contenteditable="true"]')
  if (!field) return null
  const tag = field.tagName.toLowerCase()
  if (tag === 'input') {
    const type = (field.getAttribute('type') || 'text').toLowerCase()
    if (!['text', 'search', 'email', 'url', 'tel', 'number'].includes(type)) return null
  }
  const hint = `${field.getAttribute('autocomplete') || ''} ${field.getAttribute('name') || ''} ${field.getAttribute('aria-label') || ''}`.toLowerCase()
  if (/password|secret|token|one-time|otp|passcode|cc-number|cc-csc/.test(hint)) return null
  const text = (tag === 'input' || tag === 'textarea' ? field.value : field.innerText || '').trim().slice(0, 240)
  if (!text) return null
  const rect = field.getBoundingClientRect()
  return {
    text,
    box: {
      x1: Math.max(0, rect.left / innerWidth), y1: Math.max(0, rect.top / innerHeight),
      x2: Math.min(1, rect.right / innerWidth), y2: Math.min(1, rect.bottom / innerHeight),
    },
  }
}

document.addEventListener('input', (event) => {
  if (!event.isTrusted) return
  if (pending) clearTimeout(pending)
  const data = readableField(event.target)
  if (!data) return
  pendingData = data
  pending = setTimeout(flushPending, 900)
}, true)

document.addEventListener('focusout', flushPending, true)
ipcRenderer.on('browserPage:flushTyping', flushPending)
