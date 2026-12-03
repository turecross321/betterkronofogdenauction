# Better Kronofogden auction browser

## Context
auktion.kronofogden.se splits items into auction rounds and 48-item pages, which makes browsing painful.
We build a small invite-only site that mirrors the active items into one continuous feed, sends email
alerts, and links back to the original item page for bidding. We never log in or bid on your behalf.

Decisions made: free cloud hosting, you + friends, Swedish/English toggle, and all four extras
(favorites, price history, map/distance, digest + deals). The project folder is empty (greenfield).

## What I verified on their site (2026-12-03)
| Source | Gives |
|---|---|
| `/auk/w.AuctionList?inC=KFM&inMode=1` | Upcoming and ended auctions. Today: one "Webauktion", 365 items |
| `/auk/w.ObjectList?inC=KFM&inA=WEB&inPageNo=N` | 48 cards per page: object id, auction id, item no, title, address, thumbnails |
| `/auk/w2.Live_js?inAuctionId=WEB&...` | Contains the path of the live data file (`/auktemp/<name>.ajax`) |
| that `.ajax` file (~37 KB) | All items at once: id, current bid, time left, start price, auction id |
| `/auk/w.object?inC=KFM&inA=..&inO=..` | Description, images, viewing and pickup times. Also the bid redirect target |

Pages are server-rendered, so no headless browser is needed. `robots.txt` does not exist.

**Caveat:** the start price in their HTML is obfuscated with hidden decoy digits, which suggests they
do not want it scraped naively. We do not need to decode it, since the live data file has it in plain
text. I have not reviewed their terms of use. We keep load low (about 1-2 requests per minute), keep
the site invite-only, label it unofficial, and link back. If they block or object, the tool stops working.

## Stack
| Part | Choice | Why |
|---|---|---|
| Language | TypeScript everywhere | Scraper, API and UI share types and search logic |
| Runtime/hosting | Cloudflare Workers + static assets | Free, always on, one deploy |
| API | Hono | Small, made for Workers |
| Database | Cloudflare D1 (SQLite), plain SQL migrations | Free tier is enough |
| Scheduling | One Cron Trigger, every minute | Drives scraping, alerts and digest |
| Frontend | React + Vite + Tailwind, TanStack Query + Virtual | Fast infinite scroll |
| Map | Leaflet + OpenStreetMap, Nominatim geocoding (cached) | Free, no API key |
| Email | Brevo free tier behind a `Mailer` interface | Can send to friends without owning a domain (verify deliverability; with a domain, Resend is the swap) |
| Login | Invite list + emailed magic link, signed cookie | No passwords |
| Tests | Vitest, using saved HTML/`.ajax` fixtures | Catches their markup changing |

## Structure
```
betterkronofogdenauction/
  wrangler.jsonc            Worker, D1 binding, cron
  migrations/               SQL schema
  src/
    shared/                 types, query matching (used by UI filters AND alerts), i18n keys
    worker/
      index.ts              fetch handler + scheduled handler
      scraper/              auctionList.ts, objectList.ts, live.ts, objectDetail.ts, fetcher.ts
      jobs/                 queue.ts, syncLive.ts, crawl.ts, geocode.ts, alerts.ts, digest.ts, closeItems.ts
      api/                  items.ts, auth.ts, searches.ts, favorites.ts, history.ts, calendar.ts
      mail/                 mailer.ts, brevo.ts, templates/
    web/
      pages/                Feed, Item, Deals, Map, Favorites, Alerts, History, Login
      components/           ItemCard, FilterBar, Countdown, ...
      i18n/                 sv.json, en.json
  test/                     fixtures/ + parser, matching and alert tests
```

## How data flows
```
cron (1/min) -> syncLive: live file -> update changed bids/end times in D1
             -> one queued crawl job: a list page, or a new item's detail page, or a geocode
             -> alerts: new items x saved searches, favorites ending soon / over max price
             -> digest (once each morning, Swedish time)
browser -> /api/items (all active items, cached) -> filter and sort instantly client-side
"Bid" button -> opens the original w.object page
```
- Work is split into tiny jobs because the free plan allows about 10 ms CPU and 50 outgoing requests per run.
- A full list crawl (8 pages) every ~30 minutes, new item details filled in one at a time.
- The live file is parsed with a strict regex, never `eval`. Its path is re-read from `Live_js`.
- A failed or empty parse never deletes data, and emails you after repeated failures.

### Tables
`auctions`, `items` (incl. bid, start price, ends_at, status, first_seen, location_id), `item_images`,
`locations` (address, lat/lng, county), `categories`, `jobs`, `users`, `login_tokens`,
`saved_searches`, `favorites` (with max price), `hidden_items`, `sent_notifications` (no duplicate mail),
`results` (final price snapshot for history).

## Features in version 1
- **Feed:** every active item in one scroll; sort by ending soon, newest, price, bid; filter by text,
  category, county, price, distance, "shipping offered"; live countdowns; "new since your last visit";
  hide items you never want to see; filters stored in the URL so views can be bookmarked and shared.
- **Bid button:** opens the real item page.
- **Search alerts:** words (all/any/exclude), max price, county or distance, category. Instant mail or
  digest only. Matches partial words, so "cykel" finds "elcykel".
- **Favorites:** mail before closing, and when the bid passes your max.
- **Deals + digest:** low or no bids ending soon; morning summary of new matches.
- **Price history:** stores the last seen bid when an item closes; shows similar past items. It starts
  empty and builds up over time. Backfill from their ended auctions/price PDFs is a later spike.
- **Map + distance:** pickup locations, distance from a home point kept in your browser, `.ics` download
  for viewing and pickup times.

## More ideas (not in v1, pick any later)
- Installable phone app with push notifications.
- "Triage mode": one item at a time, swipe to favorite or hide.
- One-click search for the same item on Blocket/Tradera to judge the price.
- "Worth the drive": group your favorites by pickup place and date.
- Warnings pulled from descriptions (defects, untested, missing keys) shown as tags.
- Max-bid calculator including fees and travel cost.
- Watch an address or town and get mail when a new round appears there.

## Build order
1. **Spike:** scaffold, parsers + fixtures, deploy a minimal Worker. Confirm CPU limit, that Cloudflare
   can reach their site, and the live-file column meanings (days/hours/min/sec, flags). If the free CPU
   limit fails, I come back to you (options: smaller chunks, or $5/month paid plan).
2. D1 schema, sync jobs.
3. Feed UI with filters, bid button, sv/en.
4. Login, saved searches, email alerts.
5. Favorites, deals, digest.
6. Map/distance/calendar, price history.

Implementation: `git init`, then delegate the heavy coding to Codex per your global instructions, with
me reviewing diffs and running tests after each step. Nothing is pushed without asking you.

## What you will need to do
- Create a free Cloudflare account and run `! npx wrangler login` (step 1).
- Create a free Brevo account, verify a sender address, and set the API key with `wrangler secret put` (step 4).
- Give me the email addresses to invite.

## Verification
- `npm test`: parsers against fixtures, query matching, alert de-duplication, year handling in dates.
- `wrangler dev --test-scheduled`: run cron locally; compare item count and sample bids with their site.
- Browser check of feed, filters, language toggle and bid redirect.
- Send a real test alert to your address; after deploy, watch `wrangler tail` for CPU and fetch errors.
