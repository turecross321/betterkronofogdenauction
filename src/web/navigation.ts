import { useMemo, useSyncExternalStore } from 'react'

function subscribe(callback: () => void) {
  window.addEventListener('popstate', callback)
  window.addEventListener('feed-url', callback)
  return () => {
    window.removeEventListener('popstate', callback)
    window.removeEventListener('feed-url', callback)
  }
}

export function useParams() {
  const search = useSyncExternalStore(subscribe, () => window.location.search)
  return useMemo(() => new URLSearchParams(search), [search])
}

export function updatedUrl(updates: Record<string, string | string[] | null>) {
  const url = new URL(window.location.href)
  for (const [key, value] of Object.entries(updates)) {
    url.searchParams.delete(key)
    if (value) for (const entry of typeof value === 'string' ? [value] : value) url.searchParams.append(key, entry)
  }
  return `${url.pathname}${url.search}${url.hash}`
}

export function navigate(updates: Parameters<typeof updatedUrl>[0], replace = false, fromFeed = false) {
  const path = updatedUrl(updates)
  if (path === `${location.pathname}${location.search}${location.hash}`) return
  if (replace) history.replaceState(history.state, '', path)
  else history.pushState({ fromFeed }, '', path)
  window.dispatchEvent(new Event('feed-url'))
}

export async function fetchJson<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(path, { signal })
  if (response.status === 401) window.dispatchEvent(new Event('session-expired'))
  if (!response.ok) throw new Error(String(response.status))
  return response.json() as Promise<T>
}

export function readLocal<T>(key: string, fallback: T): T {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null') ?? fallback } catch { return fallback }
}

export function writeLocal(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* Keep the current in-memory state. */ }
}
