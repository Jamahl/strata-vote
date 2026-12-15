// Reads a pasted lot roll: a PIQ or spreadsheet export with headings, or plain "1, Priya Shah, 120" lines.
// Papa is passed in because the browser loads it as a script and Node as a package.

const lotNumber = (cell = '') => cell.match(/^(?:(?:lot|unit)\s*)?([\w/-]*\d[\w/-]*)$/i)?.[1]
const amount = (cell = '') => /^[\d,]+(\.\d+)?$/.test(cell) ? Number(cell.replaceAll(',', '')) : undefined

function findColumns(cells) {
  const find = (...patterns) => {
    for (const pattern of patterns) {
      const index = cells.findIndex((cell) => pattern.test(cell) && !/address|e-?mail|phone|mobile|date|code|balance/i.test(cell))
      if (index >= 0) return index
    }
    return -1
  }
  const entitlement = find(/entitle/i, /^u\.?\s?o?\.?\s?e\.?$/i)
  const lot = cells.findIndex((cell, i) => i !== entitlement && /^lot(\s*(no|num|number|#))?\.?$/i.test(cell))
  const name = find(/^owners?(\s*names?)?(\(s\))?$/i, /owner/i, /name/i)
  return lot >= 0 && name >= 0 ? { lot, name, entitlement } : null
}

function readPlain(cells, tabbed) {
  const number = lotNumber(cells[0])
  if (number && cells.length > 1) {
    const rest = cells.slice(1).filter(Boolean)
    const words = rest.filter((cell) => amount(cell) === undefined)
    return { number, name: tabbed ? words[0] : words.join(', '), entitlement: amount(rest.at(-1)) }
  }
  // Copied from a PDF: "Lot 1 Priya Shah 120" with only spaces between columns.
  const match = cells.join(', ').match(/^(?:lot\s+)?(\S*\d\S*)\s+(.*?[a-z].*?)(?:\s+([\d,]+(?:\.\d+)?))?$/i)
  return match ? { number: match[1], name: match[2], entitlement: amount(match[3]) } : {}
}

export function readRoll(text, Papa) {
  const tabbed = text.includes('\t')
  const rows = Papa.parse(text.trim(), { delimiter: tabbed ? '\t' : ',', skipEmptyLines: 'greedy' }).data
    .map((row) => row.map((cell) => cell.replace(/\s+/g, ' ').trim()))
  const lots = []
  const skipped = []
  let columns
  for (const cells of rows) {
    const heading = findColumns(cells)
    if (heading) {
      columns = heading
      continue
    }
    const lot = columns
      ? { number: lotNumber(cells[columns.lot]), name: cells[columns.name], entitlement: amount(cells[columns.entitlement]) }
      : readPlain(cells, tabbed)
    if (lot.number && lot.name) lots.push(lot)
    else skipped.push(cells.filter(Boolean).join(' '))
  }
  return { lots, skipped }
}
