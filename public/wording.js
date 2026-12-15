import { html } from './html.js'

// Lays out motion wording for reading. The words themselves are never changed.

const RESOLUTION = /^(ordinary|special|unanimous) resolution$|^resolution without dissent$/i
const PART = /^\(?([a-z]|[ivx]{1,4}|\d{1,2}(?:\.\d{1,2})?)[.)]\s+(.+)/i
const BULLET = /^[-•–]\s+(.+)/
// A few words with no figures, brackets or closing punctuation, such as "Business Arising".
const isHeading = (text) => text.split(/\s+/).length <= 5 && !/[\d()]|[.,;:!?]$/.test(text)

export function readWording(text) {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  return lines.map((line, i) => {
    if (RESOLUTION.test(line)) return { kind: 'resolution', text: line }
    const part = line.match(PART)
    if (part) return { kind: 'part', mark: part[1], text: part[2], heading: isHeading(part[2]) }
    const bullet = line.match(BULLET)
    if (bullet) return { kind: 'bullet', text: bullet[1] }
    return { kind: i < lines.length - 1 && isHeading(line) ? 'heading' : 'text', text: line }
  })
}

// Links become tappable and dollar amounts stand out.
const inline = (text) => text.split(/(https?:\/\/[^\s<>"]+|\$\d[\d,]*(?:\.\d+)?)/).map((piece, i) => i % 2 === 0 ? piece
  : piece.startsWith('$') ? html`<strong>${piece}</strong>` : html`<a href="${piece}" target="_blank" rel="noopener noreferrer">${piece}</a>`)

export const wording = (text) => html`<div class="wording">${readWording(text).map((line) => line.kind === 'part'
  ? html`<div class="part"><strong>${line.mark}.</strong><div>${line.heading ? html`<strong>${line.text}</strong>` : inline(line.text)}</div></div>`
  : html`<div class="${line.kind}">${inline(line.text)}</div>`)}</div>`

export const summaryText = (summary) => html`<div class="summary"><div class="label">AI summary</div>${summary}</div>`
