// Every interpolated value is escaped unless it is itself html`...`.
class Html { constructor(text) { this.text = text } }
const escape = (value) => String(value).replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
const toText = (value) => Array.isArray(value) ? value.map(toText).join('')
  : value instanceof Html ? value.text : value == null || value === false ? '' : escape(value)
export const html = (parts, ...values) => new Html(parts.reduce((out, part, i) => out + toText(values[i - 1]) + part))
