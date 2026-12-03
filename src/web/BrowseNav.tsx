import type { Locale, Message } from './i18n'
import { navigate, updatedUrl, useParams } from './navigation'

export function BrowseNav({ local }: { local: Locale }) {
  const params = useParams()
  const current = params.get('view') ?? (params.get('deals') === '1' ? 'deals' : 'auctions')
  const pages = ['auctions', 'swipe', 'deals', 'favorites', 'map'] as const satisfies readonly Message[]
  return <nav className="browse-nav" aria-label={local.t('browseNavigation')}>
    {pages.map(page => {
      const updates = {
        view: page === 'favorites' || page === 'map' || page === 'swipe' ? page : null,
        deals: page === 'deals' ? '1' : null,
        item: null,
      }
      return <a key={page} aria-current={page === current ? 'page' : undefined} href={updatedUrl(updates)} onClick={event => {
        if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        navigate(updates)
      }}>{local.t(page)}</a>
    })}
  </nav>
}
