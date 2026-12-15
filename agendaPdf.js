import Anthropic from '@anthropic-ai/sdk'
import { PDFDocument } from 'pdf-lib'

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['meetingName', 'items', 'complete'],
  properties: {
    meetingName: { type: 'string', description: 'The strata scheme and meeting, such as "Harbour View Strata Plan 1234 AGM 2026". Empty if not stated.' },
    items: {
      type: 'array',
      description: 'One entry for every numbered agenda item, in document order.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['number', 'title', 'details', 'summary', 'answers', 'options', 'page'],
        properties: {
          number: { type: 'integer', description: 'The item number printed in the agenda.' },
          title: { type: 'string', description: 'The item heading exactly as printed, without its number.' },
          details: { type: 'string', description: 'The wording under the heading, copied as printed.' },
          summary: { type: 'string', description: 'One plain sentence, under 25 words, telling an owner what this item is about.' },
          answers: { type: 'string', enum: ['yes_no', 'custom', 'none'], description: 'yes_no to vote for or against, custom to pick one of several alternatives, none when there is nothing to vote on.' },
          options: { type: 'array', items: { type: 'string' }, description: 'The alternatives to pick from when answers is custom, up to 10 of them. Otherwise empty, and also empty when the document does not name the alternatives.' },
          page: { type: 'integer', description: 'The PDF page the item starts on, counting from 1.' },
        },
      },
    },
    complete: { type: 'boolean', description: 'true if the end of the agenda is in this PDF, false if the pages stop before the agenda finishes or begins.' },
  },
}

const PROMPT = `This PDF is the notice of a strata company's general meeting, usually in Western Australia. Copy its agenda so the AGM manager can run the meeting from it.

Finding the agenda
- The agenda has an underlined heading, usually "Agenda Items", followed by numbered headings: 1, 2, 3 and so on. Those numbered headings are the agenda items.
- Skip unnumbered entries before item 1, such as Welcome, Attendance and Quorum.
- The notice often has attachments after the agenda, such as the previous meeting's minutes, accounts, insurance and forms. They have numbered lists of their own. Take nothing from them.

Copying the items
- Return exactly one entry per numbered heading, from the first to the last, in order. Never skip, merge, split, reorder or renumber them. Include items with nothing to vote on, such as appointing the meeting's chairperson, other matters and the close.
- Parts inside an item, such as a, b and c or 3.1 and 3.2, stay together in that item's details.
- title is the heading exactly as printed, without the number.
- details is the resolution type if printed, then the wording of the motion, copied word for word with each lettered part on its own line. Put each bullet point and table row on its own line, starting with "- ". In a table row, say what each figure is using the column headings, such as "- Contribution 3: 01/01/2027, $19.22 per unit entitlement, GST Inc, due 01/01/2027". Leave out "Please note" and explanatory notes, advice, page numbers and page headers. Join lines that were only broken to fit the page.
- If the agenda has no numbers, number its items yourself in order. If the PDF has no agenda, return no items.

Summarising each item
- summary is one sentence, under 25 words, that an owner with no strata knowledge understands at first read. Say what is being decided and the amount or date that matters most, if there is one.
- Use everyday words instead of terms like "resolve", "pursuant to" or "effect a compromise". Start with what happens, such as "Approves a $47,196 budget for day-to-day running costs.", not with "This item" or "Owners will vote".
- Stay neutral and use only what the item says. Never recommend a vote or add background of your own.

Choosing how each item is answered
- none: nothing is put to the vote, such as a confirmation, a discussion, other matters or the close.
- yes_no: one motion to accept or reject, even if it has several parts that apply together. Voters get Yes, No and Abstain automatically. Use this for electing several council members at once.
- custom: voters pick exactly one of several live alternatives, such as competing quotes, dates, nominees for one position, or instructions joined by "or". If the alternatives are not named, leave options empty for the manager to fill in.
- Write each option as a short label, under 100 characters, that a voter can tell apart at a glance, without its letter or number.`

// A message that is safe and useful to show the manager.
export class PdfError extends Error {}

// Notices can run to hundreds of pages of attachments, but the agenda is near the front.
const FRONT_PAGES = 20
async function frontPages(pdf) {
  try {
    const whole = await PDFDocument.load(pdf)
    if (whole.getPageCount() <= FRONT_PAGES) return
    const front = await PDFDocument.create()
    for (const page of await front.copyPages(whole, [...Array(FRONT_PAGES).keys()])) front.addPage(page)
    return Buffer.from(await front.save())
  } catch (error) {
    console.error('Could not split a PDF, so reading all of it:', error.message)
  }
}

// Reads the agenda out of a PDF. Nothing is saved: the manager reviews the result first.
export async function readAgendaPdf(pdf) {
  const front = await frontPages(pdf)
  const found = front && await askClaude(front)
  return found?.complete && found.items.length ? found : askClaude(pdf)
}

async function askClaude(pdf) {
  if (!process.env.ANTHROPIC_API_KEY) throw new PdfError('Reading PDFs needs ANTHROPIC_API_KEY in the .env file')
  let response
  try {
    response = await new Anthropic().messages.create({
      model: 'claude-sonnet-5-5',
      max_tokens: 16000,
      output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } },
      messages: [{ role: 'user', content: [
        { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: pdf.toString('base64') } },
        { type: 'text', text: PROMPT },
      ] }],
    })
  } catch (error) {
    console.error('Reading a PDF failed:', error.status ?? '', error.message)
    if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) throw new PdfError('The Claude API key was not accepted. Check it in the .env file')
    if (error instanceof Anthropic.RateLimitError) throw new PdfError('Claude is busy. Wait a minute and try again')
    if (error instanceof Anthropic.BadRequestError) throw new PdfError('This PDF could not be read. It may be password protected, damaged or too long')
    throw new PdfError('Could not reach Claude to read the PDF. Try again')
  }
  if (response.stop_reason !== 'end_turn') {
    console.error('Reading a PDF stopped early:', response.stop_reason)
    throw new PdfError(response.stop_reason === 'max_tokens' ? 'This agenda is too long to read in one go. Try a shorter PDF' : 'Claude could not read this PDF')
  }
  return JSON.parse(response.content.find((block) => block.type === 'text').text)
}
