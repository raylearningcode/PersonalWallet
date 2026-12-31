import { useLayoutEffect, useState } from 'react'
import { safeGet } from '@/lib/utils'

export function useActivityTheme(owner: string) {
  const key = owner + ':finpath_theme'
  const [navy, setNavy] = useState(() => safeGet(key) === 'navy')
  useLayoutEffect(() => {
    const refresh = () => {
      const selected = safeGet(key) === 'navy'
      document.documentElement.dataset.theme = selected ? 'navy' : 'light'
      setNavy(selected)
    }
    refresh()
    window.addEventListener('storage', refresh)
    return () => window.removeEventListener('storage', refresh)
  }, [key])
  const toggle = () => {
    const theme = navy ? 'light' : 'navy'
    document.documentElement.dataset.theme = theme
    setNavy(!navy)
    try { localStorage.setItem(key, theme) } catch { /* still applied until reload */ }
  }
  return { navy, toggle }
}
