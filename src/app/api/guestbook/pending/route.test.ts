/** @jest-environment node */
import { GET } from './route'
import * as db from '@/lib/guestbook-db'

jest.mock('@/lib/guestbook-db')

const mocked = db as jest.Mocked<typeof db>

beforeEach(() => {
  jest.resetAllMocks()
  mocked.isGuestbookConfigured.mockReturnValue(true)
})

describe('GET /api/guestbook/pending', () => {
  it.each([
    [0, 0],
    [1, 1],
    [10, 10],
    [11, '10+'],
  ])('reports %s waiting as %s and nothing else', async (count, pending) => {
    mocked.countPending.mockResolvedValue(count)
    const response = await GET()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ pending })
  })

  it('is cached for an hour without serving stale counts', async () => {
    mocked.countPending.mockResolvedValue(0)
    const header = (await GET()).headers.get('cache-control')
    expect(header).toContain('s-maxage=3600')
    expect(header).not.toContain('stale-while-revalidate')
  })

  it('reports an error, not zero, when the database fails', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {})
    mocked.countPending.mockRejectedValue(new Error('secret detail'))
    const response = await GET()
    expect(response.status).toBe(503)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const text = await response.text()
    expect(text).not.toContain('pending')
    expect(text).not.toContain('secret detail')
    log.mockRestore()
  })

  it('reports an error, not zero, when the database is not configured', async () => {
    mocked.isGuestbookConfigured.mockReturnValue(false)
    expect((await GET()).status).toBe(503)
    expect(mocked.countPending).not.toHaveBeenCalled()
  })
})
