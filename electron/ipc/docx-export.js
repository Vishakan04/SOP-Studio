import fs from 'node:fs/promises'
import path from 'node:path'
import {
  Document, Packer, Paragraph, TextRun, ImageRun, Table, TableRow, TableCell,
  AlignmentType, WidthType, BorderStyle, ShadingType, convertInchesToTwip,
} from 'docx'
import sharp from 'sharp'
import { parseRichCaption } from '../../src/lib/richCaption.js'

// --- Style spec, ported 1:1 from the Python DocxEngine constants ---
const FONT = 'Calibri'
const BODY_COLOR = '404040'
const SIZE_TITLE = 36   // half-points = 18pt
const SIZE_STEP_HEAD = 28 // 14pt
const SIZE_BODY = 24    // 12pt
const LINE_SPACING = 276 // 1.15 lines (240 = single line)
const HIGHLIGHT_COLOR = 'F79646'

const PAGE_MARGIN_IN = 0.5 // ~1.27cm
const CONTENT_INDENT_IN = 0.5

function run(text, { bold = false, italics = false, underline = false, size = SIZE_BODY, color = BODY_COLOR, font = FONT } = {}) {
  return new TextRun({ text, bold, italics, underline: underline ? {} : undefined, size, color, font })
}

// Image-step captions are user-rich-edited (real bold/underline/italic/color/font from
// CaptionBar, not markdown) -- parseRichCaption turns the stored HTML-lite string into runs
// that map directly onto docx TextRun options.
function richRuns(caption, opts = {}) {
  return parseRichCaption(caption).map((r) => run(r.text, {
    bold: r.bold,
    italics: r.italic,
    underline: r.underline,
    color: r.color ? r.color.replace(/^#/, '') : BODY_COLOR,
    font: r.font || FONT,
    ...opts,
  }))
}

function paraSpacing({ before = 0, after = 0 } = {}) {
  return { line: LINE_SPACING, lineRule: 'auto', before, after }
}

// docx's TextRun does NOT treat an embedded "\n" as a line break -- the whole string just
// becomes one <w:t> text node, so Word renders it as a single run-on line (unlike PDFKit, which
// genuinely does split on "\n"). Code/Note captions are real multi-line text now (BlockEditor's
// <textarea>), so each line needs its own TextRun with an explicit break between them.
function multilineRuns(text, opts = {}) {
  const lines = String(text ?? '').split('\n')
  const runs = []
  lines.forEach((line, i) => {
    if (i > 0) runs.push(new TextRun({ text: '', break: 1 }))
    runs.push(run(line, opts))
  })
  return runs
}

const cellBorder = { style: BorderStyle.SINGLE, size: 4, color: '000000' }
function calloutBox(contentWidthTwip, pairs) {
  const children = []
  pairs.forEach(([label, text], i) => {
    if (i > 0) children.push(new TextRun({ text: '', break: 2 }))
    children.push(run(label, { bold: true }))
    children.push(...multilineRuns(text))
  })
  return new Table({
    width: { size: contentWidthTwip, type: WidthType.DXA },
    columnWidths: [contentWidthTwip],
    rows: [
      new TableRow({
        children: [
          new TableCell({
            width: { size: contentWidthTwip, type: WidthType.DXA },
            borders: { top: cellBorder, bottom: cellBorder, left: cellBorder, right: cellBorder },
            children: [new Paragraph({ spacing: paraSpacing(), children })],
          }),
        ],
      }),
    ],
  })
}

// Boxed, shaded code block -- visual parity with the in-app editor's code panel (BlockEditor)
// and with calloutBox's note styling above. A Table (not a plain Paragraph) so it reads as a
// distinct block; TableRow splits across a page break by default (cantSplit isn't set), so a
// long code block still paginates cleanly instead of needing manual page-break math here.
function codeBox(contentWidthTwip, code) {
  return new Table({
    width: { size: contentWidthTwip, type: WidthType.DXA },
    columnWidths: [contentWidthTwip],
    rows: [
      new TableRow({
        children: [
          new TableCell({
            width: { size: contentWidthTwip, type: WidthType.DXA },
            shading: { fill: 'F2F2F2', type: ShadingType.CLEAR, color: 'auto' },
            borders: { top: cellBorder, bottom: cellBorder, left: cellBorder, right: cellBorder },
            children: [new Paragraph({
              spacing: paraSpacing(),
              children: multilineRuns(code, { font: 'Consolas', size: 20, color: '000000' }),
            })],
          }),
        ],
      }),
    ],
  })
}

// Draws the same annotation set the editor shows (orange highlight boxes; blurred regions
// via a real Gaussian blur) onto a flattened raster copy for export -- matches the editor 1:1.
// Exported so the PDF export can reuse the exact same rendering instead of duplicating it.
export async function renderAnnotatedImage(srcPath, annotations, border) {
  const meta = await sharp(srcPath).metadata()
  const w = meta.width, h = meta.height

  // Everything is layered in ONE composite() call: sharp replaces (not appends) the overlay
  // list on each call, so splitting blurs and boxes across two calls silently dropped the
  // first layer -- that was the "highlights and blur missing from the export" bug.
  const blurComposites = []
  for (const b of annotations.filter((a) => a.type === 'blur')) {
    const x = Math.max(0, Math.round(Math.min(b.x1, b.x2) * w))
    const y = Math.max(0, Math.round(Math.min(b.y1, b.y2) * h))
    const bw = Math.min(w - x, Math.round(Math.abs(b.x2 - b.x1) * w))
    const bh = Math.min(h - y, Math.round(Math.abs(b.y2 - b.y1) * h))
    if (bw < 1 || bh < 1) continue
    const region = await sharp(srcPath).extract({ left: x, top: y, width: bw, height: bh }).blur(15).toBuffer()
    blurComposites.push({ input: region, left: x, top: y })
  }

  let overlayComposite = null
  const svgParts = []
  for (const a of annotations) {
    if (a.type !== 'box') continue
    const x1 = Math.min(a.x1, a.x2) * w, x2 = Math.max(a.x1, a.x2) * w
    const y1 = Math.min(a.y1, a.y2) * h, y2 = Math.max(a.y1, a.y2) * h
    // Stored colors may or may not carry a leading '#'; normalize so the SVG never sees '##'.
    const color = String(a.color || HIGHLIGHT_COLOR).replace(/^#/, '')
    svgParts.push(`<rect x="${x1}" y="${y1}" width="${x2 - x1}" height="${y2 - y1}" fill="none" stroke="#${color}" stroke-width="4"/>`)
  }
  if (border) svgParts.push(`<rect x="2" y="2" width="${w - 4}" height="${h - 4}" fill="none" stroke="gray" stroke-width="3"/>`)
  if (svgParts.length) {
    const svg = Buffer.from(`<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg">${svgParts.join('')}</svg>`)
    // sharp's SVG rasterizer can round to a pixel size a hair off the declared width/height
    // (density rounding), which composite() rejects outright ("must have same dimensions or
    // smaller") -- forcing the rendered overlay back to exactly w x h avoids that regardless of
    // the source screenshot's resolution.
    let overlay = await sharp(svg).resize(w, h, { fit: 'fill' }).png().toBuffer()
    // Hard backstop: resize's own internal rounding can in rare cases still leave the raster a
    // hair larger than requested -- extract() forces it exactly, since composite() has zero
    // tolerance for "close enough".
    const overlayMeta = await sharp(overlay).metadata()
    if (overlayMeta.width !== w || overlayMeta.height !== h) {
      overlay = await sharp(overlay).resize(w, h, { fit: 'fill' }).extract({ left: 0, top: 0, width: w, height: h }).png().toBuffer()
    }
    overlayComposite = { input: overlay, left: 0, top: 0 }
  }

  // composite()/resize() are lazy -- they only queue instructions, so a dimension-mismatch
  // failure surfaces at the final .toBuffer() below, not at the .composite() call itself. Try
  // the full render (blur + highlight/border overlay) first; if THAT throws for any reason,
  // fall back to blur-only -- blur is a privacy redaction and must never silently disappear,
  // but a decorative highlight box is safe to drop rather than failing the whole export.
  try {
    const composites = overlayComposite ? [...blurComposites, overlayComposite] : blurComposites
    let pipeline = sharp(srcPath)
    if (composites.length) pipeline = pipeline.composite(composites)
    const buffer = await pipeline.png().toBuffer()
    return { buffer, width: w, height: h }
  } catch {
    let pipeline = sharp(srcPath)
    if (blurComposites.length) pipeline = pipeline.composite(blurComposites)
    const buffer = await pipeline.png().toBuffer()
    return { buffer, width: w, height: h }
  }
}

export async function exportDocx(outPath, { meta, steps }) {
  const pageWidthTwip = convertInchesToTwip(8.5)
  const marginTwip = convertInchesToTwip(PAGE_MARGIN_IN)
  const contentWidthTwip = pageWidthTwip - marginTwip * 2
  const contentWidthIn = 8.5 - PAGE_MARGIN_IN * 2

  const children = []

  children.push(new Paragraph({
    alignment: AlignmentType.CENTER,
    spacing: paraSpacing(),
    children: [run(`${meta.less || ''} ${meta.demo || ''}`.trim(), { bold: true, size: SIZE_TITLE })],
  }))
  children.push(new Paragraph({
    alignment: AlignmentType.CENTER,
    spacing: paraSpacing(),
    children: [run(meta.title || '', { bold: true, size: SIZE_TITLE })],
  }))
  children.push(calloutBox(contentWidthTwip, [
    ['Objective: ', meta.obj || ''], ['Tools: ', meta.tool || ''], ['Prerequisites: ', meta.pre || ''],
  ]))
  children.push(new Paragraph({ spacing: paraSpacing() }))

  children.push(new Paragraph({ spacing: paraSpacing(), children: [run('Steps to be followed:', { bold: false, size: SIZE_BODY })] }))

  let mc = 0
  for (const s of steps) {
    if (s.type === 'header') {
      mc += 1
      children.push(new Paragraph({
        indent: { left: convertInchesToTwip(CONTENT_INDENT_IN) },
        spacing: paraSpacing(),
        children: [run(`${mc}. ${s.caption}`, { bold: false })],
      }))
    }
  }
  children.push(new Paragraph({ spacing: paraSpacing() }))

  mc = 0
  let sc = 0
  for (const s of steps) {
    if (s.type === 'header') {
      mc += 1; sc = 0
      children.push(new Paragraph({
        spacing: paraSpacing({ before: mc > 1 ? 160 : 0, after: 80 }),
        children: [run(`Step ${mc}: `, { bold: true, size: SIZE_STEP_HEAD }), run(s.caption, { bold: true, size: SIZE_STEP_HEAD })],
      }))
    } else if (s.type === 'code') {
      children.push(codeBox(contentWidthTwip, s.caption || ''))
      children.push(new Paragraph({ spacing: paraSpacing({ after: 80 }) }))
    } else if (s.type === 'note') {
      children.push(calloutBox(contentWidthTwip, [['Note: ', s.caption]]))
    } else if (s.type === 'image') {
      if (!s.imgPath) continue // empty sub-step the user never attached an image to
      sc += 1
      const runs = [run(`${mc}.${sc} `, { bold: false }), ...richRuns(s.caption)]
      children.push(new Paragraph({
        indent: { left: convertInchesToTwip(CONTENT_INDENT_IN) },
        // A gap between the sentence and its screenshot -- previously 0, which packed the
        // caption directly against the image with no breathing room.
        spacing: paraSpacing({ after: 80 }),
        children: runs,
      }))

      const { buffer, width, height } = await renderAnnotatedImage(s.imgPath, s.annotations || [], s.border)
      const displayWidthIn = contentWidthIn - CONTENT_INDENT_IN
      const displayWidthPx = displayWidthIn * 96
      const displayHeightPx = displayWidthPx * (height / width)

      children.push(new Paragraph({
        indent: { left: convertInchesToTwip(CONTENT_INDENT_IN) },
        // A bigger gap after the screenshot, before the next step's caption -- keeps each
        // step visually as its own group instead of the whole document reading as one block.
        spacing: paraSpacing({ after: 220 }),
        children: [new ImageRun({
          data: buffer,
          transformation: { width: displayWidthPx, height: displayHeightPx },
          type: 'png',
        })],
      }))
    }
  }

  const doc = new Document({
    sections: [{
      properties: {
        page: {
          size: { width: pageWidthTwip, height: convertInchesToTwip(11) },
          margin: { top: marginTwip, bottom: marginTwip, left: marginTwip, right: marginTwip },
        },
      },
      children,
    }],
  })

  let finalPath = outPath
  let counter = 1
  const { dir, name, ext } = path.parse(outPath)
  while (await fs.access(finalPath).then(() => true).catch(() => false)) {
    finalPath = path.join(dir, `${name} (${counter})${ext}`)
    counter += 1
  }

  const buffer = await Packer.toBuffer(doc)
  await fs.writeFile(finalPath, buffer)
  return finalPath
}
