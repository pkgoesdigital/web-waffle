import { checkSite } from './site-check'

function site(overrides: Record<string, number> = {}, missingHeader = '') {
  return jest.fn(async (url: string) => {
    const path = new URL(url).pathname
    return {
      status: overrides[path] ?? (path.startsWith('/.') ? 404 : 200),
      headers: { has: (name: string) => name !== missingHeader },
    }
  })
}

beforeAll(() => {
  // jsdom's AbortSignal has no timeout().
  AbortSignal.timeout ??= () => new AbortController().signal
})

describe('checkSite', () => {
  it('passes a healthy site', async () => {
    expect(await checkSite(site())).toEqual([])
  })

  it('reports a failing route', async () => {
    expect(await checkSite(site({ '/api/guestbook': 500 }))).toEqual(['/api/guestbook returned 500'])
  })

  it('reports a missing security header', async () => {
    expect(await checkSite(site({}, 'x-frame-options'))).toEqual([
      'security header x-frame-options is missing',
    ])
  })

  it('reports an exposed private file', async () => {
    expect(await checkSite(site({ '/.env': 200 }))).toEqual(['/.env is publicly readable'])
  })

  it('reports an unreachable site instead of throwing', async () => {
    const failures = await checkSite(async () => {
      throw new Error('offline')
    })
    expect(failures).toContain('/ could not be reached')
  })
})
