export const SITE_URL = 'https://www.paulaklimas.com'

const PAGES = [
  '/',
  '/about',
  '/writing',
  '/portfolio',
  '/contact',
  '/cpw-neighborhood-watch',
  '/api/posts',
  '/api/guestbook',
]
const PRIVATE_PATHS = ['/.env', '/.env.local', '/.git/config']
const REQUIRED_HEADERS = [
  'content-security-policy',
  'strict-transport-security',
  'x-content-type-options',
  'x-frame-options',
  'referrer-policy',
]

type Fetch = (
  url: string,
  init?: RequestInit
) => Promise<{ status: number; headers: { has(name: string): boolean } }>

export async function checkSite(fetchFn: Fetch, siteUrl = SITE_URL): Promise<string[]> {
  const failures: string[] = []

  async function get(path: string) {
    try {
      return await fetchFn(`${siteUrl}${path}`, { signal: AbortSignal.timeout(20_000) })
    } catch {
      failures.push(`${path} could not be reached`)
      return null
    }
  }

  for (const path of PAGES) {
    const response = await get(path)
    if (!response) continue
    if (response.status !== 200) failures.push(`${path} returned ${response.status}`)
    if (path === '/') {
      for (const header of REQUIRED_HEADERS) {
        if (!response.headers.has(header)) failures.push(`security header ${header} is missing`)
      }
    }
  }

  for (const path of PRIVATE_PATHS) {
    const response = await get(path)
    if (response?.status === 200) failures.push(`${path} is publicly readable`)
  }

  return failures
}
