import { useEffect, useRef } from 'react'
import type { Language } from './i18n'

interface Widget {
  render(element: HTMLElement, options: {
    sitekey: string; language: Language; action: string; size: 'flexible'; theme: 'light' | 'dark';
    callback: (token: string) => void; 'expired-callback': () => void; 'error-callback': () => void
  }): string
  remove(id: string): void
}

const widget = () => (window as Window & { turnstile?: Widget }).turnstile
let loading: Promise<Widget> | undefined

function load() {
  const ready = widget()
  if (ready) return Promise.resolve(ready)
  loading ??= new Promise<Widget>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
    script.async = true
    script.onload = () => {
      const api = widget()
      if (api) resolve(api)
      else reject()
    }
    script.onerror = () => { script.remove(); reject() }
    document.head.appendChild(script)
  }).catch(error => { loading = undefined; throw error })
  return loading
}

export function Turnstile({ siteKey, language, dark, onToken, onError }: {
  siteKey: string; language: Language; dark: boolean; onToken: (token: string) => void; onError: () => void
}) {
  const container = useRef<HTMLDivElement>(null)
  const onErrorRef = useRef(onError)
  useEffect(() => { onErrorRef.current = onError }, [onError])
  useEffect(() => {
    let active = true
    let id: string | undefined
    onToken('')
    void load().then(api => {
      if (active && container.current) id = api.render(container.current, {
        sitekey: siteKey, language, theme: dark ? 'dark' : 'light', action: 'login', size: 'flexible',
        callback: value => { if (active) onToken(value) },
        'expired-callback': () => { if (active) onToken('') },
        'error-callback': () => { if (active) { onToken(''); onErrorRef.current() } },
      })
    }).catch(() => { if (active) onErrorRef.current() })
    return () => {
      active = false
      if (id !== undefined) widget()?.remove(id)
    }
  }, [siteKey, language, dark, onToken])
  return <div ref={container} className="challenge" />
}
