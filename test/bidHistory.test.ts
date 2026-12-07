import { expect, it } from 'vitest'
import { parseBids } from '../src/worker/scraper/objectDetail'
import { fixture } from './fixtures'

const at = (iso: string) => Date.parse(iso)

it('reads the bid table with weekday times and leaves out the starting price', () => {
  // The saved page was fetched on Thursday 3 December 2026.
  expect(parseBids(fixture('ended-object-detail.html'), at('2026-12-03T12:00:00Z')))
    .toEqual([{ at: at('2026-11-30T11:35:00+01:00'), amount: 15_000 }])
})

it('reads dated and relative times in Swedish time', () => {
  const rows = ['2026-11-25 15:04', 'Idag 00:10', 'Igår 23:50', 'Fredag 08:00']
    .map(time => `<tr><td><span>1&#160;500 SEK</span></td><td><span>${time}</span></td></tr>`).join('')
  expect(parseBids(`<h4>Budgivning</h4><small><table>${rows}</table>`, at('2026-12-03T23:30:00Z')).map(bid => bid.at))
    .toEqual(['2026-11-25T15:04', '2026-12-04T00:10', '2026-12-03T23:50', '2026-11-27T08:00']
      .map(time => at(time + ':00+01:00')))
  expect(parseBids('<p>No bids</p>', 0)).toEqual([])
})
