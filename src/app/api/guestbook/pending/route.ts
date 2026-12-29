import { NextResponse } from 'next/server'
import { countPending, isGuestbookConfigured } from '@/lib/guestbook-db'

export const dynamic = 'force-dynamic'

const MAX_SHOWN = 10

function unavailable() {
  return NextResponse.json(
    { error: 'The guestbook is not available right now.' },
    { status: 503, headers: { 'Cache-Control': 'no-store' } }
  )
}

/** Public by design, so it returns a capped count and never entry content. */
export async function GET() {
  if (!isGuestbookConfigured()) return unavailable()

  try {
    const count = await countPending(MAX_SHOWN + 1)
    return NextResponse.json(
      { pending: count > MAX_SHOWN ? `${MAX_SHOWN}+` : count },
      // No stale-while-revalidate: a once-a-day reader would always get the old count.
      { headers: { 'Cache-Control': 'public, max-age=0, s-maxage=3600' } }
    )
  } catch (error) {
    console.error('guestbook pending count failed:', error)
    return unavailable()
  }
}
