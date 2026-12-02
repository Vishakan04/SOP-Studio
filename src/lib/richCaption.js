// Captions are stored as a small controlled HTML string -- only <b>, <u>, <i>, and
// <span style="color:...;font-family:..."> ever appear, because the only thing that ever
// writes them is CaptionBar's sanitizer (below) or the AI caption prompt (which is instructed
// to emit only <b>). Everything here is plain string/DOM logic with no bundler-specific
// APIs, so the exact same file is imported by both the renderer (CaptionBar) and the
// Electron main-process exporters (docx/pdf/html) -- one parser, one source of truth.

const TAG_RE = /<(\/?)(b|u|i|span)([^>]*)>/gi

function decodeEntities(text) {
  return text
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
}

function styleFromSpanAttrs(attrs) {
  const patch = {}
  const styleMatch = /style="([^"]*)"/i.exec(attrs || '')
  const style = styleMatch ? styleMatch[1] : ''
  const colorMatch = /color:\s*([^;]+)/i.exec(style)
  const fontMatch = /font-family:\s*([^;]+)/i.exec(style)
  if (colorMatch) {
    const color = normalizeColor(colorMatch[1].trim())
    if (/^#[0-9a-f]{6}$/i.test(color)) patch.color = color
  }
  if (fontMatch) {
    const font = fontMatch[1].trim().replace(/^['"]|['"]$/g, '')
    if (/^[\w -]{1,64}$/.test(font)) patch.font = font
  }
  return patch
}

function currentStyle(stack) {
  let s = { bold: false, underline: false, italic: false, color: null, font: null }
  for (const { patch } of stack) {
    s = { ...s, ...patch, bold: s.bold || !!patch.bold, underline: s.underline || !!patch.underline, italic: s.italic || !!patch.italic }
  }
  return s
}

function sameStyle(a, b) {
  return a.bold === b.bold && a.underline === b.underline && a.italic === b.italic && a.color === b.color && a.font === b.font
}

function mergeRuns(runs) {
  const merged = []
  for (const r of runs) {
    if (!r.text) continue
    const prev = merged[merged.length - 1]
    if (prev && sameStyle(prev, r)) prev.text += r.text
    else merged.push({ ...r })
  }
  return merged.length ? merged : [{ text: '', bold: false, underline: false, italic: false, color: null, font: null }]
}

// Captions written before the WYSIWYG editor existed (or pasted in from an old project) use
// **bold** markdown instead of real tags -- treat that as legacy input and promote it to <b>
// before tokenizing, so it still renders as bold instead of showing literal asterisks.
function promoteLegacyMarkdown(str) {
  return str.includes('**') ? str.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>') : str
}

// Caption HTML string -> flat array of styled runs: [{ text, bold, underline, italic, color, font }]
export function parseRichCaption(html) {
  const str = promoteLegacyMarkdown(String(html || ''))
  const stack = []
  const runs = []
  let lastIndex = 0
  let match

  TAG_RE.lastIndex = 0
  while ((match = TAG_RE.exec(str))) {
    const [full, closing, tag, attrs] = match
    const textBefore = str.slice(lastIndex, match.index)
    if (textBefore) runs.push({ text: decodeEntities(textBefore), ...currentStyle(stack) })
    lastIndex = match.index + full.length

    if (closing) {
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].tag === tag) { stack.splice(i, 1); break }
      }
    } else {
      const patch = {}
      if (tag === 'b') patch.bold = true
      if (tag === 'u') patch.underline = true
      if (tag === 'i') patch.italic = true
      if (tag === 'span') Object.assign(patch, styleFromSpanAttrs(attrs))
      stack.push({ tag, patch })
    }
  }
  const rest = str.slice(lastIndex)
  if (rest) runs.push({ text: decodeEntities(rest), ...currentStyle(stack) })

  return mergeRuns(runs)
}

export function plainTextOf(html) {
  return parseRichCaption(html).map((r) => r.text).join('')
}

// rgb(r,g,b) -> #rrggbb; passes through anything already hex. Chromium normalizes inline
// `style.color` to rgb(...) even when you set it from a hex value, so this conversion is the
// important direction in practice.
export function normalizeColor(value) {
  const rgbMatch = /rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/i.exec(value)
  if (rgbMatch) {
    return '#' + [1, 2, 3].map((i) => Number(rgbMatch[i]).toString(16).padStart(2, '0')).join('')
  }
  return value
}

// Any Times-like/monospace-like requested family maps to the matching PDF base-14 font --
// pdfkit needs zero embedding/subsetting for these, so there's no risk of the Calibri
// TTF-subsetting bug (see pdf-export.js) no matter what the user picks in the editor.
export function mapFontFamilyForPdf(font, { bold = false, italic = false } = {}) {
  const name = String(font || '').toLowerCase()
  let family = 'Helvetica'
  if (name.includes('times') || name.includes('georgia') || name.includes('serif')) family = 'Times'
  else if (name.includes('courier') || name.includes('consolas') || name.includes('mono')) family = 'Courier'

  if (family === 'Times') {
    if (bold && italic) return 'Times-BoldItalic'
    if (bold) return 'Times-Bold'
    if (italic) return 'Times-Italic'
    return 'Times-Roman'
  }
  if (family === 'Courier') {
    if (bold && italic) return 'Courier-BoldOblique'
    if (bold) return 'Courier-Bold'
    if (italic) return 'Courier-Oblique'
    return 'Courier'
  }
  if (bold && italic) return 'Helvetica-BoldOblique'
  if (bold) return 'Helvetica-Bold'
  if (italic) return 'Helvetica-Oblique'
  return 'Helvetica'
}

// --- Renderer-only: reads a live contentEditable's DOM and rebuilds a clean canonical HTML
// string using only our controlled tag vocabulary. Guards against every shape Chromium's
// execCommand can produce (<b> vs <strong>, <font color/face> vs inline style, nested spans,
// stray <div>/<br> from Enter key, font-weight:700 instead of bold, etc.) so what gets stored
// is always parseable by parseRichCaption above. Never called from the main process --
// referencing `Node`/DOM globals here is safe because none of it runs until called.
export function sanitizeEditableHtml(container) {
  function styleFromNode(node) {
    const patch = {}
    const tag = node.tagName.toLowerCase()
    if (tag === 'b' || tag === 'strong') patch.bold = true
    if (tag === 'u') patch.underline = true
    if (tag === 'i' || tag === 'em') patch.italic = true
    if (tag === 'font') {
      if (node.getAttribute('color')) patch.color = normalizeColor(node.getAttribute('color'))
      if (node.getAttribute('face')) patch.font = node.getAttribute('face')
    }
    const style = node.style
    if (style) {
      const weight = style.fontWeight
      if (weight === 'bold' || (weight && Number(weight) >= 600)) patch.bold = true
      if ((style.textDecorationLine || style.textDecoration || '').includes('underline')) patch.underline = true
      if (style.fontStyle === 'italic') patch.italic = true
      if (style.color) patch.color = normalizeColor(style.color)
      if (style.fontFamily) patch.font = style.fontFamily.replace(/^['"]|['"]$/g, '').split(',')[0].trim()
    }
    return patch
  }

  function walk(node, active) {
    if (node.nodeType === Node.TEXT_NODE) {
      return node.textContent ? [{ text: node.textContent, ...active }] : []
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return []
    const tag = node.tagName.toLowerCase()
    if (tag === 'br') return [{ text: ' ', ...active }] // single-line box; a stray Enter becomes a space, not a break
    const merged = { ...active, ...styleFromNode(node) }
    let out = []
    node.childNodes.forEach((child) => { out = out.concat(walk(child, merged)) })
    return out
  }

  let runs = []
  container.childNodes.forEach((child) => {
    runs = runs.concat(walk(child, { bold: false, underline: false, italic: false, color: null, font: null }))
  })
  return serializeRuns(mergeRuns(runs))
}

function escapeHtml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function serializeRuns(runs) {
  return runs.map((r) => {
    let inner = escapeHtml(r.text)
    const styleParts = []
    const color = r.color && normalizeColor(r.color)
    if (color && /^#[0-9a-f]{6}$/i.test(color)) styleParts.push(`color:${color}`)
    if (r.font && /^[\w -]{1,64}$/.test(r.font)) styleParts.push(`font-family:${r.font}`)
    if (styleParts.length) inner = `<span style="${styleParts.join(';')}">${inner}</span>`
    if (r.italic) inner = `<i>${inner}</i>`
    if (r.underline) inner = `<u>${inner}</u>`
    if (r.bold) inner = `<b>${inner}</b>`
    return inner
  }).join('')
}

// Project files and AI responses are untrusted. Rebuild their captions from the small set of
// tags/styles we understand before inserting them into a DOM or a standalone HTML export.
export function sanitizeCaptionHtml(html) {
  return serializeRuns(parseRichCaption(html))
}
