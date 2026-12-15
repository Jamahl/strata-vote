// Reads agendas and answers pasted from an email or document.

const lines = (text) => text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
const OPTION = /^option\s*\d*\s*[=:]\s*(.+)/i

// One item per line. "- text" lines are details of the item above them, and "Option 1 = text" lines are its answers.
export function readAgenda(text) {
  const items = []
  for (const line of lines(text)) {
    const detail = line.match(/^[-•–]\s*(.+)/)?.[1]
    const option = line.match(OPTION)?.[1]
    if (detail && items.length) items.at(-1).details.push(detail)
    else if (option && items.length) items.at(-1).options.push(option)
    else items.push({ title: (detail ?? line).replace(/^\d+[.)]\s+/, ''), details: [], options: [] })
  }
  return items.map((item) => ({ ...item, details: item.details.join('\n') }))
}

// One answer per line, without any bullet, number or "Option 1 =" in front.
export const readAnswers = (text) => lines(text).map((line) => line.match(OPTION)?.[1] ?? line.replace(/^([-•–*]|\d+[.)]|[a-z][.)])\s+/i, ''))

// "Which day suits?" needs its own answers, while "Adopt the budget" is a yes or no.
export const looksLikeChoice = (title) => /^(which|what|when|where|who|how|choose|select|pick)\b/i.test(title.trim())
