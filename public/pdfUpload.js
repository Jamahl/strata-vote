import { html } from './html.js'

const MAX_MB = 20

// Reads an agenda PDF and hands the items to the editor, where they wait for the manager to confirm them.
export function pdfUpload(root, agenda, onMeetingName) {
  root.innerHTML = html`<div class="drop"><div><strong>Start from a PDF</strong><div class="small soft">Drop the AGM notice or agenda here. The meeting name and agenda are filled in for you to check.</div></div>
      <button type="button">Choose PDF</button><input type="file" accept="application/pdf,.pdf" aria-label="Agenda PDF" hidden></div>
    <div class="pdf-status" role="status"></div>
    <p class="small soft">The PDF is sent to Claude to be read. Strata Town does not keep it.</p>`.text
  const drop = root.querySelector('.drop')
  const button = root.querySelector('.drop button')
  const picker = root.querySelector('input')
  const status = root.querySelector('.pdf-status')
  const show = (markup) => { status.innerHTML = markup.text }

  async function read(file) {
    if (button.disabled || !file) return
    if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') return show(html`<p class="bad">${file.name} is not a PDF.</p>`)
    if (file.size > MAX_MB * 1024 * 1024) return show(html`<p class="bad">${file.name} is over ${MAX_MB} MB. Try a smaller PDF.</p>`)
    button.disabled = true
    show(html`<p class="reading">Reading ${file.name}…</p>`)
    try {
      const response = await fetch('/api/agenda-pdf', { method: 'POST', headers: { 'content-type': 'application/pdf' }, body: file })
        .catch(() => { throw new Error('No connection. Try again') })
      const found = await response.json()
      if (!response.ok) throw new Error(found.error)
      review(file.name, found)
    } catch (error) {
      show(html`<p class="bad">${error.message}</p>`)
    }
    button.disabled = false
  }

  function review(name, { meetingName, items }) {
    if (meetingName) onMeetingName(meetingName)
    if (!items.length) return show(html`<p class="warn">No agenda was found in ${name}. You can still add items under Agenda.</p>`)
    agenda.addForReview(items, () => show(html`<p class="good">Agenda items confirmed. You can still edit them.</p>`), () => show(html``))
    const jump = items.findIndex((item, i) => item.number !== i + 1)
    show(html`<p><strong>${items.length} ${items.length === 1 ? 'item' : 'items'} read from ${name}.</strong> They are under Agenda below. Check each one against the PDF, then confirm.</p>
      ${jump >= 0 && html`<p class="warn">Item ${jump + 1} below is numbered ${items[jump].number} in the PDF. Check for a missing or extra item.</p>`}
      <p><button type="button" class="main">Review agenda</button></p>`)
    status.querySelector('.main').addEventListener('click', () => document.querySelector('#agenda').closest('fieldset').scrollIntoView({ behavior: 'smooth' }))
  }

  button.addEventListener('click', () => picker.click())
  picker.addEventListener('change', () => { read(picker.files[0]); picker.value = '' })
  drop.addEventListener('dragover', (event) => { event.preventDefault(); drop.classList.add('over') })
  drop.addEventListener('dragleave', () => drop.classList.remove('over'))
  drop.addEventListener('drop', (event) => {
    event.preventDefault()
    drop.classList.remove('over')
    read(event.dataTransfer.files[0])
  })
}
