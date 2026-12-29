const token = process.env.GITHUB_TOKEN
export const repo = process.env.GITHUB_REPOSITORY ?? 'pkgoesdigital/web-waffle'

export async function github<T>(
  path: string,
  init: { method?: string; body?: unknown; raw?: boolean } = {}
): Promise<T> {
  const response = await fetch(`https://api.github.com${path}`, {
    method: init.method ?? 'GET',
    headers: {
      Accept: init.raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: init.body ? JSON.stringify(init.body) : undefined,
  })
  if (!response.ok) {
    throw new Error(`GitHub ${init.method ?? 'GET'} ${path}: ${response.status} ${await response.text()}`)
  }
  return (await response.json()) as T
}
