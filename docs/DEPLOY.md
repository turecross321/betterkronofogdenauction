# Deploy to kronofogden.ture.fish

## Prepare Cloudflare and Gmail

1. Add `ture.fish` to the Cloudflare account that will own the Worker. The zone must be active. Check for an existing DNS record or Worker binding at `kronofogden.ture.fish` before assigning the custom domain.
2. In Cloudflare, create a managed Turnstile widget for `kronofogden.ture.fish`. Copy its site key and secret key. Keep the widget hostname restricted to this host.
3. Use a dedicated Gmail account. Enable 2-Step Verification and generate an App Password. The privacy page publishes `CONTACT_EMAIL` if configured and otherwise publishes `GMAIL_USER`.
4. From the project root, authenticate Wrangler and create the production D1 database once. If it already exists, get its ID from `d1 list` instead.

```powershell
npx.cmd --no-install wrangler login
npx.cmd --no-install wrangler d1 create betterkronofogdenauction --no-update-config
npx.cmd --no-install wrangler d1 list
```

In `wrangler.jsonc`, add `database_id` to the existing `DB` entry using the UUID printed by Cloudflare. Keep `PUBLIC_URL` and the custom-domain route as configured. Leave out `LOCAL_SYNC`, `LOCAL_NO_SCRAPE` and `LOCAL_PORT` in production.

## Apply migrations and import the archive

Apply migrations before importing. If this is a fresh launch, import before starting the Worker so its scheduled writes and the archive import have separate headroom.

```powershell
npx.cmd --no-install wrangler d1 migrations apply DB --remote
$archivePlan = Join-Path $env:TEMP ('auction-cloud-import-' + [guid]::NewGuid().ToString())
node scripts/cloud-backfill.mjs --out $archivePlan
Get-Content (Join-Path $archivePlan 'plan.json')
```

The staging script reads the local SQL exports and replays them against an isolated local D1. It leaves the source exports intact. With the 55 exports present on 3 December 2026, it replayed 2,546 SQL statements for 500 lots and 497 thumbnails. The largest statement was 81,602 bytes. Each of the two FTS indexes contains 500 documents.

| Counter | Rows |
| --- | ---: |
| Local D1 `rows_written`, FTS enabled | 7,454 |
| Local D1 `rows_written`, ordinary indexes enabled and FTS triggers disabled | 6,454 |
| Incremental SQLite changes from both FTS indexes, including shadow-table writes at commit | 19,974 |
| Conservative planning cost including both FTS indexes and ordinary indexes | **26,428** |

The planning cost is about 26% of the 100,000 D1 writes per UTC day on Free. The local D1 row counter and SQLite change count measure different operations. The estimate adds the incremental FTS changes to the ordinary D1 counter. The migration and import ledger add a small setup cost. Verify actual usage in the Cloudflare dashboard because the remote importer and FTS merges can account for work differently.

The current snapshot produces one day file. A larger archive is grouped into daily files with a target of 75,000 estimated writes per file. Keep the same staging directory and plan until the import completes. Each day file is a single D1 import with a content hash written to its ledger on success.

```powershell
$batch = 'day-01.sql'
npx.cmd --no-install wrangler d1 execute DB --remote --file (Join-Path $archivePlan $batch)
npx.cmd --no-install wrangler d1 execute DB --remote --command "SELECT hash FROM cloud_backfill_imports ORDER BY hash;"
```

Compare the ledger hashes to `plan.json`. If a command is interrupted, query the ledger before trying again. A missing ledger table means the first file did not complete. Skip hashes already present. If there are multiple day files, advance in order after the quota resets at 00:00 UTC and check that the account has enough daily write allowance. Run the same command with the next filename. Keep the generated files in the temporary directory or another private location because they contain archived listings.

```powershell
npx.cmd --no-install wrangler d1 execute DB --remote --command "SELECT status, COUNT(*) AS items FROM items GROUP BY status;"
```

## Set secrets and publish

The account needs a workers.dev subdomain before Cloudflare accepts the cron trigger (open **Workers & Pages** once in the dashboard), even though `workers_dev` is off. `node scripts/set-secrets.mjs`, run in your own terminal, uploads the Gmail and Tradera values from `.dev.vars` and asks for the two Turnstile keys; it replaces the individual commands below.

Enter values at Wrangler's prompts. On a first launch, accept Wrangler's prompt to create a draft Worker if it appears.

```powershell
npx.cmd --no-install wrangler secret put GMAIL_USER
npx.cmd --no-install wrangler secret put GMAIL_APP_PASSWORD
npx.cmd --no-install wrangler secret put TURNSTILE_SITE_KEY
npx.cmd --no-install wrangler secret put TURNSTILE_SECRET_KEY
```

Set `CONTACT_EMAIL` the same way if you want to publish a different address. Leave `INVITED_EMAILS` unset or empty for public registration. If this Worker already has a legacy invite restriction, remove it in the dashboard or with `wrangler secret delete INVITED_EMAILS`. `MAX_ACCOUNTS` defaults to 100 and accepts integers from 1 through 1,000. For Tradera, optionally set `TRADERA_APP_ID` and `TRADERA_APP_KEY` as Worker secrets. Use separate quota allocations or avoid concurrent local pricing jobs with the same Tradera credentials because local and cloud D1 ledgers are independent.

```powershell
npm.cmd test
npm.cmd run typecheck
npm.cmd run build
npx.cmd --no-install wrangler deploy
```

## Launch checks

- Confirm the HTTPS custom domain in **Workers & Pages → Domains & Routes**. Open the feed, item detail and map in a signed-out window. The robots file disallows crawling and responses include `X-Robots-Tag`. Shared cache entries for auction feeds and details are anonymous. A request carrying a session cookie gets a fresh private response for those routes.
- Confirm real Turnstile and Gmail delivery from the Worker. Request a login link, confirm it, try a notification test email and verify that visiting its unsubscribe page alone leaves mail enabled. Confirm unsubscribe and delete a disposable account afterward.
- Check the Worker and D1 dashboards after the first scheduled runs. The Free targets are about 10 ms CPU, 50 subrequests per invocation, 100,000 Worker requests per day, 5 million D1 rows read per day and 100,000 D1 rows written per day. Public expensive reads are limited to 30 requests per minute per IP at each edge location. Limits and shared cache entries are location-local. The first sync and initial queue processing are the most write-intensive. If needed, pause the cron trigger in the dashboard and resume on a later UTC day.
- The dedicated Gmail account can attempt up to 120 recipients per UTC day through this Worker. Up to 40 are login links, of which at most 25 go to new addresses. The notification pool is 80. Saved-search, test and digest mail together can take at most 40 of that pool. Digests can take at most 12. Favourite and under-value alerts may use all remaining notification capacity. The per-account cap is eight notification attempts per UTC day.
- Check mobile layout in Swedish and English in both themes. Real Cloudflare CPU, SMTP, Turnstile, Cache API behaviour at the custom domain and D1 billing require the deployed environment.

## Verify or refresh the Tradera mapping offline

Run `node scripts/tradera-audit.ts <leaves.tsv> <local SQLite copy>` with the supplied leaf export and a copy of the active database. Include the SQLite WAL in the copy if it exists. Each mapped leaf must resolve to one expected ID within its named parent when disambiguation is necessary. A changed or ambiguous leaf needs review before updating `src/worker/valuation/traderaCategories.ts`.

The supplied export contains 34 top categories and 3,842 leaves. All 44 mapped targets resolved. Rebuilding the tree from its leaf paths produced 256,707 bytes of JSON. Decode, JSON parse and reduction averaged about 1.25 ms CPU locally with a 2.5 ms 95th-percentile wall time. The reduced catalog is 787 bytes, well within D1's row-size limit. The cloud Worker uses the verified reduced catalog directly, so the scheduled pricing job avoids downloading and parsing the full tree. Local runs can fetch and reduce the real tree and cache the result for a week. Both modes count all Tradera requests against a rolling 450-request daily limit in their own database.

The current local snapshot maps 16 of 343 active lots. The mapping requires identifying details and excludes bundles, accessories and vague queries. The supplied PS5 pricing response maps to leaf 1000006 and a 6,701 SEK suggestion.
