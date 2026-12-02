import sharp from 'sharp'
import pngToIco from 'png-to-ico'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

// Rounded-square card in the app's own accent green, with a simple camera/capture glyph --
// matches the sidebar's empty-state illustration so the brand mark and the in-app iconography
// read as the same design, not a generic unrelated monogram.
const svg = `
<svg width="1024" height="1024" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#6fbf4a"/>
      <stop offset="100%" stop-color="#3f7324"/>
    </linearGradient>
  </defs>
  <rect x="48" y="48" width="928" height="928" rx="220" fill="url(#bg)"/>
  <rect x="48" y="48" width="928" height="928" rx="220" fill="none" stroke="rgba(255,255,255,0.18)" stroke-width="6"/>
  <g transform="translate(222,250)" stroke="#ffffff" stroke-width="34" stroke-linecap="round" stroke-linejoin="round" fill="none">
    <rect x="0" y="60" width="580" height="420" rx="56"/>
    <path d="M160 60 L205 -18 Q218 -40 243 -40 H337 Q362 -40 375 -18 L420 60"/>
    <circle cx="290" cy="280" r="108"/>
  </g>
  <circle cx="770" cy="300" r="46" fill="#F79646"/>
</svg>
`.trim()

const pngPath = path.join(__dirname, 'icon-1024.png')
await sharp(Buffer.from(svg)).png().toFile(pngPath)

const sizes = [16, 24, 32, 48, 64, 128, 256]
const pngBuffers = await Promise.all(
  sizes.map((size) => sharp(pngPath).resize(size, size).png().toBuffer())
)

const icoBuffer = await pngToIco(pngBuffers)
await fs.writeFile(path.join(__dirname, 'icon.ico'), icoBuffer)
await fs.unlink(pngPath)
console.log('Generated build/icon.ico')
