import fs from 'fs'
import path from 'path'
import matter from 'gray-matter'

const CONTENT_DIR = path.join(process.cwd(), 'src', 'content')

const ALLOWED_PHONES = ['7209132000', '7203360025']
const ALLOWED_EMAILS = ['klimaspaula@gmail.com', 'hd8aide@gmail.com']

const EVENT_TYPES = ['meeting', 'cleanup', 'social', 'dpd', 'other']
const EVENT_STATUSES = ['confirmed', 'tentative', 'cancelled']

function load(folder: string) {
  const dir = path.join(CONTENT_DIR, folder)
  return fs
    .readdirSync(dir)
    .filter((file) => file.endsWith('.md'))
    .map((file) => {
      const raw = fs.readFileSync(path.join(dir, file), 'utf-8')
      return { name: path.basename(file, '.md'), raw, data: matter(raw).data }
    })
}

function findPrivateData(raw: string): string[] {
  const phones = (raw.match(/(?:\+?1[-. ]?)?\(?\d{3}\)?[-. ]?\d{3}[-. ]\d{4}\b/g) ?? []).filter(
    (phone) => !ALLOWED_PHONES.includes(phone.replace(/\D/g, '').slice(-10))
  )
  const emails = (raw.match(/[\w.%+-]+@[\w.-]+\.[a-z]{2,}/gi) ?? []).filter(
    (email) =>
      !ALLOWED_EMAILS.includes(email.toLowerCase()) &&
      !email.toLowerCase().endsWith('@denvergov.org')
  )
  const links = raw.match(/mail\.google\.com|chat\.whatsapp\.com|[\w-]+\.zoom\.us\/\S*/gi) ?? []
  const html = raw.match(/<\/?[a-z!][^>]*>|javascript:/gi) ?? []
  return [...phones, ...emails, ...links, ...html]
}

const events = load('events')
const newsletters = load('newsletters')

describe('findPrivateData', () => {
  it.each([
    'Call (303) 555-0123',
    'Call +1 (303) 555-0123',
    'neighbor@example.com',
    'https://mail.google.com/mail/u/0/#inbox/abc',
    'https://us02web.zoom.us/j/123',
    '<script>alert(1)</script>',
    '[link](javascript:void)',
  ])('flags %s', (text) => {
    expect(findPrivateData(text)).not.toEqual([])
  })

  it.each(['720-913-2000', '720.913.2000', 'isabella.cervantes@denvergov.org', '5am–7am → 9'])(
    'allows %s',
    (text) => {
      expect(findPrivateData(text)).toEqual([])
    }
  )
})

describe('CPW events', () => {
  it.each(events)('$name is valid and safe to publish', ({ name, raw, data }) => {
    expect(data.slug).toBe(name)
    expect(data.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(name.startsWith(data.date)).toBe(true)
    expect(EVENT_TYPES).toContain(data.type)
    expect(EVENT_STATUSES).toContain(data.status)
    expect(data.title).toBeTruthy()
    expect(data.source).toBeTruthy()
    expect(findPrivateData(raw)).toEqual([])
  })

  it('has unique ids', () => {
    const ids = events.map(({ data }) => data.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
})

describe('CPW newsletters', () => {
  it.each(newsletters)('$name is valid and safe to publish', ({ name, raw, data }) => {
    const month = name.slice(0, 7)
    expect(name).toBe(`${month}-cpw-recap`)
    expect(data.slug).toBe(name)
    expect(data.id).toBe(`cpw-newsletter-${month}`)
    expect(String(data.date).startsWith(month)).toBe(true)
    expect(['published', 'draft']).toContain(data.status)
    expect(data.period).toBeTruthy()
    expect(findPrivateData(raw)).toEqual([])
  })
})
