import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'

if (window.sop?.debugLog) {
  const log = (label) => (...args) => window.sop.debugLog(`[${label}] ${args.map((a) => (a && a.stack) || String(a)).join(' ')}`)
  window.addEventListener('error', (e) => log('error')(e.message, e.error))
  window.addEventListener('unhandledrejection', (e) => log('unhandledrejection')(e.reason))
  const origError = console.error
  console.error = (...args) => { log('console.error')(...args); origError(...args) }
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

// Fade out and remove the inline splash (see index.html) now that the real UI has mounted --
// requestAnimationFrame so this runs after React's first paint, not before it.
requestAnimationFrame(() => {
  const splash = document.getElementById('splash')
  if (!splash) return
  splash.style.opacity = '0'
  setTimeout(() => splash.remove(), 250)
})
