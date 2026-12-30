import { render, screen } from '@testing-library/react'
import NavLinks from './NavLinks'

jest.mock('next/navigation', () => ({ usePathname: () => '/about' }))
jest.mock('@/components/ThemeToggle/ThemeToggle', () => {
  const MockThemeToggle = () => null
  return MockThemeToggle
})

describe('NavLinks', () => {
  it('links Services and its dropdown to rabbitbrush.io', () => {
    render(<NavLinks />)
    expect(screen.getByRole('link', { name: 'Services' })).toHaveAttribute('href', 'https://www.rabbitbrush.io/services')
    expect(screen.getByRole('link', { name: 'AI Overseer' })).toHaveAttribute('href', 'https://www.rabbitbrush.io/services/ai-overseer')
  })
})
