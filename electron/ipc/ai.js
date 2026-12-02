import OpenAI from 'openai'
import sharp from 'sharp'
import { getOpenaiKey } from '../config.js'

const HIGHLIGHT_COLOR = '#F79646'

let client = null
let cachedKey = ''

function getClient() {
  const key = getOpenaiKey()
  if (!key) { client = null; cachedKey = ''; return null }
  if (client && key === cachedKey) return client
  client = new OpenAI({ apiKey: key, timeout: 30000, maxRetries: 1 })
  cachedKey = key
  return client
}

// Sends the FULL screenshot (not a per-box crop) to the vision model, but downscaled and
// recompressed to a much lighter JPEG -- screen text is high-contrast (unlike a photo), so it
// tolerates real compression, and seeing the whole frame (not just an isolated crop) is what
// lets the model actually tell a text field from a button, which a tight crop often couldn't.
// When there's more than one highlighted box, a small numbered badge (1, 2, 3...) is drawn at
// each box's own top-left corner, in draw order -- that's the one visual cue the model needs to
// know "highlighted region 2 is the second action", instead of silently guessing at an action it
// can't actually see.
const AI_MAX_EDGE = 1280
const AI_JPEG_QUALITY = 65
const BADGE_FILL = '#F79646'

async function buildImageForAI(imgPath, annotations) {
  const meta = await sharp(imgPath).metadata()
  const w = meta.width, h = meta.height
  const boxes = (annotations || []).filter((a) => a.type === 'box')

  // NOTE: sharp's composite()/resize() calls are LAZY -- they just queue instructions and don't
  // actually run (or validate dimensions) until the pipeline is finally executed with .toBuffer().
  // The first version of this fallback awaited nothing inside its try/catch, so the real
  // "Image to composite must have same dimensions or smaller" failure was thrown later, outside
  // the catch, and still reached the user. Fixed by actually materializing the composited image
  // (awaiting .toBuffer()) right here, inside the try, so a failure is caught for real.
  let annotatedBuffer = null
  if (boxes.length) {
    try {
      const svgParts = []
      boxes.forEach((b, i) => {
        // Guard against malformed/legacy annotation shapes (missing or non-numeric x/y) --
        // an SVG shape built from NaN coordinates can misbehave in the rasterizer in ways that
        // are hard to predict, so a bad box is skipped entirely rather than risking the whole
        // overlay (and the caption that depends on it).
        if (![b.x1, b.y1, b.x2, b.y2].every((n) => Number.isFinite(n))) return
        const x1 = Math.min(b.x1, b.x2) * w, x2 = Math.max(b.x1, b.x2) * w
        const y1 = Math.min(b.y1, b.y2) * h, y2 = Math.max(b.y1, b.y2) * h
        // Stored colors may or may not carry a leading '#', and could in principle be an
        // unprefixed CSS name -- always emit a clean "#rrggbb", never a malformed "#orange".
        const rawColor = String(b.color || HIGHLIGHT_COLOR)
        const color = /^#?[0-9a-f]{6}$/i.test(rawColor) ? rawColor.replace(/^#/, '') : HIGHLIGHT_COLOR.replace(/^#/, '')
        svgParts.push(`<rect x="${x1}" y="${y1}" width="${x2 - x1}" height="${y2 - y1}" fill="none" stroke="#${color}" stroke-width="4"/>`)
        // Badge is centered ON the box's top-left corner point, same reference point the user
        // described ("1 on top left of the box").
        const r = 15
        svgParts.push(`<circle cx="${x1}" cy="${y1}" r="${r}" fill="${BADGE_FILL}" stroke="#ffffff" stroke-width="2"/>`)
        svgParts.push(`<text x="${x1}" y="${y1 + 6}" font-size="19" font-family="Arial, sans-serif" font-weight="bold" fill="#ffffff" text-anchor="middle">${i + 1}</text>`)
      })
      if (svgParts.length) {
        const svg = Buffer.from(`<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg">${svgParts.join('')}</svg>`)
        // Force the overlay to exactly w x h before compositing (sharp's SVG rasterizer can
        // round a hair off the declared size), then hard-crop as a backstop in case resize's own
        // rounding still leaves it oversized -- composite() has zero tolerance either way.
        let overlay = await sharp(svg).resize(w, h, { fit: 'fill' }).png().toBuffer()
        const overlayMeta = await sharp(overlay).metadata()
        if (overlayMeta.width !== w || overlayMeta.height !== h) {
          overlay = await sharp(overlay)
            .resize(w, h, { fit: 'fill' })
            .extract({ left: 0, top: 0, width: w, height: h })
            .png().toBuffer()
        }
        // Actually run the composite HERE (awaited) instead of just queuing it on `pipeline` --
        // this is what makes the try/catch around it meaningful.
        annotatedBuffer = await sharp(imgPath).composite([{ input: overlay, left: 0, top: 0 }]).png().toBuffer()
      }
    } catch {
      // Never let a badge-drawing hiccup take down captioning entirely -- worst case the model
      // just sees the plain screenshot with no numbered badges instead of getting no image at all.
      annotatedBuffer = null
    }
  }

  let pipeline = annotatedBuffer ? sharp(annotatedBuffer) : sharp(imgPath)

  // Draw the badges at full resolution first, then downscale everything together so the badges
  // shrink proportionally with the rest of the frame instead of looking oversized.
  const longEdge = Math.max(w, h)
  if (longEdge > AI_MAX_EDGE) {
    const scale = AI_MAX_EDGE / longEdge
    pipeline = pipeline.resize({ width: Math.round(w * scale), height: Math.round(h * scale) })
  }

  return pipeline.jpeg({ quality: AI_JPEG_QUALITY }).toBuffer()
}

// Mined from the team's actual reference SOP doc: every step is one short imperative
// sentence (Click / Open / Enter / Navigate to / Select / Double-click ...), and the exact
// on-screen label being acted on is bolded. Layered on top: the user wants that same label
// also wrapped in double quotes, and NO markdown asterisks -- only the <b> tag, since the
// caption box now renders real bold rather than showing literal "**" characters.
const STYLE_RULES_BASE = `You are writing one step of a technical SOP (Standard Operating Procedure), matching this exact house style:
- Output exactly ONE short imperative sentence describing the action (unless the "combine" rule below applies).
- Start with a direct action verb: Click, Open, Enter, Type, Select, Navigate to, Double-click, Check, Enable, etc.
- Wrap any exact on-screen text you reference (a button, field, menu item, or link) in bold AND double quotes, like this: <b>"Exact Label"</b> -- OCR it precisely, preserving its exact capitalization.
- Use ONLY the <b> tag for emphasis. Never use markdown asterisks (**), never use any other tag.
- Do not end the sentence with a period.
- No preamble, no restating the step number, no explanation -- just the one instruction line.`

// Manually-attached images (dragged/browsed in, not captured with a click) never get a box
// annotation -- the highlight-focused wording below was producing confused, unusable
// responses for those (the model has nothing to call "the highlighted location"), which is
// what made "AI Caption" look broken specifically for that case.
const STYLE_RULES_NO_HIGHLIGHT = `${STYLE_RULES_BASE}\n- There is no highlight box in this image -- describe the main visible action or on-screen state instead.`

function highlightRules(count) {
  const base = `${STYLE_RULES_BASE}
- Each highlighted region has a small numbered badge (1, 2, 3, ...) pinned to its own top-left corner, in the order those actions happen.
- For EACH numbered region, first decide what kind of control it highlights: a CLICKABLE control (button, link, menu item, icon, checkbox, tab, dropdown) or a TEXT-ENTRY control (text field, search box, address bar, textarea).
- If it's a text-entry control, describe it as typing: Type <b>"the visible text already inside it"</b> in <b>"the field's label or placeholder"</b>.
- If it's clickable, describe it as clicking: Click <b>"the exact visible label"</b>.`
  if (count <= 1) return base
  return `${base}
- When region 1 is clicking/selecting a field and region 2 is the text typed into that same field (the common click-then-type pair), merge them into ONE flowing sentence instead of two lines, e.g.: Click <b>"Search"</b> and type <b>"invoice 2024"</b>.
- When the numbered regions are unrelated actions instead, write one sentence per region as a numbered list (1. 2. 3. ...), each following the rules above, in the same order.`
}

export async function generateCaption(imgPath, annotations, prevCaption) {
  const openai = getClient()
  if (!openai) return 'API Key Error. Add your OpenAI key in Settings.'
  try {
    const boxCount = (annotations || []).filter((a) => a.type === 'box').length
    const styleRules = boxCount > 0 ? highlightRules(boxCount) : STYLE_RULES_NO_HIGHLIGHT
    const buffer = await buildImageForAI(imgPath, annotations)

    const prompt = `${styleRules}\n\nPrevious step's caption (for context/continuity only, don't repeat it): '${prevCaption}'.`

    const res = await openai.chat.completions.create({
      model: 'gpt-4o',
      max_tokens: boxCount > 1 ? 150 + (boxCount - 1) * 40 : 150,
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: prompt },
          { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${buffer.toString('base64')}`, detail: 'high' } },
        ],
      }],
    })
    return res.choices[0].message.content.trim()
  } catch (e) {
    return `AI Error: ${e.message}`
  }
}

export async function processText(text, mode) {
  const openai = getClient()
  if (!openai) return 'API Key Error. Add your OpenAI key in Settings.'
  try {
    const sys = mode === 'spell'
      ? 'Fix only spelling and grammar in the visible words. Keep the technical tone and sentence structure. ' +
        'The input may contain simple HTML tags (<b>, <u>, <i>, <span style="...">) -- preserve every tag and its ' +
        'attributes exactly as-is, in the same positions relative to the text; do not add, remove, or move tags, ' +
        'and do not strip or add quote characters that appear inside the text.'
      : 'Refine text. Preserve any HTML tags exactly as-is.'
    const res = await openai.chat.completions.create({
      model: 'gpt-4o',
      messages: [{ role: 'system', content: sys }, { role: 'user', content: String(text).slice(0, 10000) }],
    })
    let out = res.choices[0].message.content.trim()
    // Models sometimes wrap the whole answer in a pair of quotes as if it were a quoted
    // string literal -- strip only that outer wrapping pair, never quotes inside the text
    // (those are load-bearing now, e.g. <b>"Download"</b>).
    if (out.length > 1 && out.startsWith('"') && out.endsWith('"')) out = out.slice(1, -1)
    return out
  } catch (e) {
    return `AI Error: ${e.message}`
  }
}

export { HIGHLIGHT_COLOR }
