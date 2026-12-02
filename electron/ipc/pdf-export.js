import fs from 'node:fs/promises'
import { createWriteStream } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { finished as streamFinished } from 'node:stream/promises'
import PDFDocument from 'pdfkit'
import { renderAnnotatedImage } from './docx-export.js'
import { parseRichCaption, mapFontFamilyForPdf } from '../../src/lib/richCaption.js'

const BODY_COLOR = '#404040'
const SIZE_TITLE = 18
const SIZE_STEP_HEAD = 14
const SIZE_BODY = 12
const PAGE_MARGIN = 36 // 0.5in in PDF points (72/in)
const CONTENT_INDENT = 36 // 0.5in

// Deliberately NOT embedding Calibri here: pdfkit/fontkit has a TTF-subsetting bug with it
// where certain glyphs (the "ti"/"tt" pairs) render correctly on screen but the ToUnicode
// CMap loses characters, so copy-pasted or searched text comes out corrupted ("Objective"
// -> "Objectve") even though the page looks fine. Standard PDF fonts have no subsetting step
// at all, so text stays perfectly extractable -- worth more than an exact font match here,
// since the docx export already gives an exact-Calibri deliverable when that's what's needed.
function registerFonts(doc) {
  doc.registerFont('Body', 'Helvetica')
  doc.registerFont('BodyBold', 'Helvetica-Bold')
}

function ensureSpace(doc, neededHeight) {
  const bottom = doc.page.height - doc.page.margins.bottom
  if (doc.y + neededHeight > bottom) doc.addPage()
}

// Bold-label / plain-value pairs in a bordered box -- the PDF equivalent of the docx
// Objective/Tools/Pre and Note callout tables.
function calloutBox(doc, pairs, x, width) {
  ensureSpace(doc, 60)
  const startY = doc.y
  let y = startY + 8
  pairs.forEach(([label, text], i) => {
    doc.font('BodyBold').fontSize(SIZE_BODY).fillColor(BODY_COLOR)
    doc.text(label, x + 10, y, { continued: true, width: width - 20, lineGap: 2 })
    doc.font('Body').text(text || '')
    y = doc.y + (i < pairs.length - 1 ? 6 : 0)
  })
  const endY = doc.y + 8
  doc.save().lineWidth(1).strokeColor('#000000').rect(x, startY, width, endY - startY).stroke().restore()
  doc.y = endY + 12
}

// Rich-formatted step caption (real bold/underline/italic/color/font from CaptionBar, not
// markdown) -- each run maps to the nearest PDF base-14 font (see mapFontFamilyForPdf) so
// there's never a TTF-subsetting risk, whatever font the user picked in the editor.
function writeCaptionLine(doc, prefix, caption, x, width) {
  doc.font('Body').fontSize(SIZE_BODY).fillColor(BODY_COLOR)
  doc.text(prefix, x, doc.y, { continued: true, width, lineGap: 2 })
  const runs = parseRichCaption(caption)
  runs.forEach((r, i) => {
    doc.font(mapFontFamilyForPdf(r.font, { bold: r.bold, italic: r.italic }))
    doc.fillColor(r.color || BODY_COLOR)
    doc.text(r.text, { continued: i < runs.length - 1, underline: r.underline })
  })
}

export async function exportPdf(outPath, { meta, steps }) {
  const doc = new PDFDocument({ size: 'LETTER', margin: PAGE_MARGIN })
  registerFonts(doc)
  const contentWidth = doc.page.width - PAGE_MARGIN * 2
  const indentX = PAGE_MARGIN + CONTENT_INDENT
  const indentWidth = contentWidth - CONTENT_INDENT

  let finalPath = outPath
  let counter = 1
  const { dir, name, ext } = path.parse(outPath)
  while (await fs.access(finalPath).then(() => true).catch(() => false)) {
    finalPath = path.join(dir, `${name} (${counter})${ext}`)
    counter += 1
  }
  const tempPath = path.join(dir, `.${name}-${randomUUID()}.tmp`)
  const output = createWriteStream(tempPath, { flags: 'wx' })
  doc.pipe(output)
  const finished = streamFinished(output)
  finished.catch(() => {}) // the rendering loop may still be running when a disk error arrives

  try {

  doc.font('BodyBold').fontSize(SIZE_TITLE).fillColor(BODY_COLOR)
    .text(`${meta.less || ''} ${meta.demo || ''}`.trim(), PAGE_MARGIN, doc.y, { align: 'center', width: contentWidth })
  doc.moveDown(0.3)
  doc.fontSize(SIZE_TITLE).text(meta.title || '', { align: 'center', width: contentWidth })
  doc.moveDown(0.6)

  calloutBox(doc, [
    ['Objective: ', meta.obj || ''], ['Tools: ', meta.tool || ''], ['Prerequisites: ', meta.pre || ''],
  ], PAGE_MARGIN, contentWidth)

  doc.font('Body').fontSize(SIZE_BODY).fillColor(BODY_COLOR).text('Steps to be followed:', PAGE_MARGIN, doc.y, { width: contentWidth })
  doc.moveDown(0.3)

  let mc = 0
  for (const s of steps) {
    if (s.type === 'header') {
      mc += 1
      ensureSpace(doc, 20)
      doc.font('Body').fontSize(SIZE_BODY).fillColor(BODY_COLOR).text(`${mc}. ${s.caption}`, indentX, doc.y, { width: indentWidth })
    }
  }
  doc.moveDown(0.6)

  mc = 0
  let sc = 0
  for (const s of steps) {
    if (s.type === 'header') {
      mc += 1; sc = 0
      if (mc > 1) doc.moveDown(0.5) // separates this step's group from the previous one
      ensureSpace(doc, 30)
      doc.font('BodyBold').fontSize(SIZE_STEP_HEAD).fillColor(BODY_COLOR)
        .text(`Step ${mc}: `, PAGE_MARGIN, doc.y, { continued: true, width: contentWidth })
      doc.text(s.caption || '')
      doc.moveDown(0.3)
    } else if (s.type === 'code') {
      // Measure the actual block height first (heightOfString) instead of guessing a fixed 20pt
      // -- a multi-line code block that doesn't fit the rest of this page now starts cleanly on
      // a fresh one instead of splitting right after its first line. A block taller than one
      // whole page still flows across pages on its own via PDFKit's own text-layout reflow.
      const codeWidth = contentWidth - 54
      doc.font('Courier').fontSize(10)
      const codeHeight = doc.heightOfString(s.caption || '', { width: codeWidth })
      ensureSpace(doc, codeHeight + 10)
      doc.fillColor('#000000').text(s.caption || '', PAGE_MARGIN + 54, doc.y, { width: codeWidth })
      doc.moveDown(0.3)
    } else if (s.type === 'note') {
      calloutBox(doc, [['Note: ', s.caption || '']], PAGE_MARGIN, contentWidth)
    } else if (s.type === 'image') {
      if (!s.imgPath) continue // empty sub-step the user never attached an image to
      sc += 1
      writeCaptionLine(doc, `${mc}.${sc} `, s.caption, indentX, indentWidth)
      doc.moveDown(0.6) // room between the sentence and its screenshot

      const { buffer, width, height } = await renderAnnotatedImage(s.imgPath, s.annotations || [], s.border)
      const dispW = indentWidth
      const dispH = dispW * (height / width)
      ensureSpace(doc, dispH + 14)
      doc.image(buffer, indentX, doc.y, { width: dispW })
      doc.y += dispH + 26 // and a bigger gap before the next step so each one reads as its own group
    }
  }

  doc.end()
  await finished
  await fs.rename(tempPath, finalPath)
  } catch (error) {
    doc.destroy()
    output.destroy()
    await finished.catch(() => {})
    await fs.unlink(tempPath).catch(() => {})
    throw error
  }
  return finalPath
}
