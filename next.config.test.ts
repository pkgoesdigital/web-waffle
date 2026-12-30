import nextConfig from './next.config'
import { getVisibleServices } from './src/data/services'

describe('next.config redirects', () => {
  it('permanently sends the services pages to rabbitbrush.io', async () => {
    expect(await nextConfig.redirects!()).toEqual([
      { source: '/services', destination: 'https://www.rabbitbrush.io/services', permanent: true },
      { source: '/services/:path*', destination: 'https://www.rabbitbrush.io/services/:path*', permanent: true },
    ])
  })

  it('keeps the slugs the new site uses', () => {
    expect(getVisibleServices().map((s) => s.slug)).toEqual(['ai-starter-pack', 'ai-build-partner', 'ai-overseer'])
  })
})
