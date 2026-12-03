# Better Kronofogden auction browser, plan v2

## Context
auktion.kronofogden.se splits items into rounds and 48-item pages. We build an unofficial public site with
one continuous feed, search, email alerts and a link back for bidding. v1 of this plan was approved, and
Codex was started on its steps 1-2 (scaffold, parsers, schema, sync jobs). v2 adds: **free valuations,
under-value alerts, browsing and searching ended auctions, and all the "more ideas"**.

Fixed decisions: Cloudflare free tier, public browsing and registration, sv/en, **everything free**.
Stack, structure, data flow and base features are unchanged (see `docs/PLAN.md`); below are the changes.

## What I checked (2026-12-03)
| Source | Finding | Use |
|---|---|---|
| Kronofogden ended auctions | Only about **one month** is kept (52 rounds; older ids return nothing) | Backfill now, then accumulate |
| Their end-price PDF | Real text with standard character maps, extractable | Clean source of hammer prices |
| Start price ("utrop") | Their site defines it as a market-adjusted estimate by the auctioneer | Free baseline value |
| Tradera API | Free. `/v4/pricing/suggestion` gives median/low/high **sold** price for a title + category; 500/day, 10/min. Licence forbids building price databases from sold items | Main market value for general goods |
| Auctionet | Public, undocumented JSON search incl. sold lots; its user terms say nothing about automation | Art, design, watches, jewellery |
| car.info | Valuation is a paid professional feature; its commercial terms forbid scraping | Link button + manual entry only |
| BilKoll valuation API | Paid, from 1 995 kr/month | Not used |

**What this means for you**
- "Every PlayStation 5 ever" is not possible: you get every one still on their site (~1 month back) plus
  every one listed from the day we start collecting. Each day without backfill loses the oldest day.
- Cars get **no automatic car.info value**. Each vehicle gets an "open on car.info" button using the
  registration number from the description, and a field where you type the value; it then drives alerts.
- Valuations are estimates. Many odd or bundled items will show "not enough data" rather than a guess.

## 1. Ended auctions and search across everything
- `scripts/backfill.ts` (runs on your PC, rate-limited, resumable): all ended rounds -> items,
  descriptions, one thumbnail, hammer price from the end-price PDF (`pdfjs-dist`). Writes SQL that is
  loaded into local D1 now and into the cloud D1 once it exists.
- Going forward `closeItems` stores the last live bid; a later local run can reconcile against the PDF.
- Items are never deleted. One small thumbnail per item is stored in D1, since their images may disappear.
- Search: SQLite FTS5 trigram index over title + description, server-side, cursor-paged. Normalises
  spellings and aliases ("playstation 5", "PlayStation5", "PS5").
- UI: Active / Ended / All switch on the same continuous scroll; ended cards show final price and date;
  a search summary shows count, median and range of final prices.

## 2. Valuation (`src/worker/valuation/`)
One module per source, each returning `{value, low, high, sampleSize, matchNote}`:
1. `utrop.ts`: auctioneer's estimate.
2. `history.ts`: similar items in our own ended data.
3. `tradera.ts`: pricing suggestion (needs your free Tradera developer keys).
4. `auctionet.ts`: sold lots with strict title matching; hammer price, excluding fees.
5. `manual.ts`: value you enter (vehicles, or any override).

`combine.ts` produces one estimate with a confidence (low/medium/high) and the card shows each source
behind it. Lots and accessories are filtered from comparisons. Tradera results are kept only as the
current value of a live item and removed when it ends, never turned into a price archive. Please read
their licence when you register (new price-data clauses apply from 2026-12-06).

## 3. Under-value alerts
- Fires when bid < X% of estimate **and** ends within N hours (defaults 60%, 2 h; adjustable per user),
  optionally limited to a saved search or category.
- Requires medium or high confidence, or your manual value; utrop alone never triggers.
- One mail per item per user; the mail shows bid, estimate, sources and time left.
- Deals page sorts by discount against estimate.

## 4. All the extra ideas
- Installable phone app (PWA) with web push, as an alternative to mail.
- Triage mode: one item at a time, swipe or keys to favourite/hide.
- One-click search links: Tradera, Blocket, Prisjakt, Auctionet, car.info.
- "Worth the drive": favourites grouped by pickup place and date.
- Warning tags from descriptions (defects, untested, missing keys, no shipping).
- Max-bid calculator: bid + travel cost vs estimate.
- Watch an address or town and get mail when a new round appears.

## New files and schema
- `migrations/0002_*.sql`: `thumbnails`, `items_fts`, `valuations`, `manual_values`, `alert_prefs`,
  `push_subscriptions`, `place_watches`; plus `items.final_price`, `regnr`, `warning_tags`.
- `scripts/backfill.ts`, `src/worker/valuation/*`, `src/worker/api/search.ts`,
  `src/worker/jobs/valuate.ts` (queued, within rate limits), web pages `Search`, `Triage`, `Trips`.
- Reuse the parsers, fetcher, job queue and shared query matching from the running steps 1-2.

## Build order
1. Review Codex's steps 1-2; run tests and build.
2. **Schema additions + backfill** (first, because history is expiring). Confirm the PDF covers all items.
3. Feed with Active/Ended/All and search.
4. Cloudflare deploy; check free CPU limit and that their site is reachable (come back to you if not).
5. Login, saved searches, email alerts.
6. Valuation, then under-value alerts and Deals.
7. Favourites, digest, map/distance/calendar.
8. Extra ideas.

Codex does the heavy coding; I review diffs and test each step. Commit after each verified step (approved
by the user). Nothing is pushed without asking.

**Local first (user decision):** the whole site must run on this PC before any Cloudflare deploy, so step 4
(deploy) moves to the end. `npm run local` starts the Worker with local D1, serves the built UI and triggers
the cron every minute. Without Gmail secrets, mail (incl. login links) is printed to the console.

## What you will need to do (all free)
- Cloudflare account, `! npx wrangler login`.
- Email goes through Gmail SMTP. Use a Gmail account with 2-step verification
  and an app password, stored as Worker secrets `GMAIL_USER` and `GMAIL_APP_PASSWORD`. Sent from the
  Worker over `cloudflare:sockets` on port 465, behind the `Mailer` interface (`mail/smtp.ts`).
  To verify at deploy: Google accepts the login from Cloudflare, and CPU use stays within limits.
- Tradera developer account (https://api.tradera.com/register), AppId and AppKey.
- Turnstile widget for the custom domain. The full public launch procedure is in [DEPLOY.md](DEPLOY.md).

## Verification
- `npm test`: parsers, PDF price extraction, search aliases, valuation combining and thresholds,
  no duplicate alerts.
- Backfill: item counts per round and sample hammer prices match their pages.
- Search "playstation" over backfilled data and compare with their rounds.
- Valuation: hand-check about 20 varied items for sane matches before enabling under-value mail.
- Browser check of feed, ended view, language toggle, bid redirect; send a real test alert.
