# Auction overview

Run `npm run local` from the checkout, then open <http://127.0.0.1:8787>. Use the project's Node version via fnm on Windows.

The command applies D1 migrations, imports new or changed `.backfill/live/sql/*.sql` files by SHA-256, builds the UI, and starts Wrangler with the local database in `.wrangler/state`. It runs a sync at startup and once a minute while the server is running (every 10 s while item descriptions and images are still being fetched). Use Ctrl+C to stop it. Restart to pick up exports that the backfill writes after startup.

On first startup after upgrading, `npm run local` also fills missing Swedish registration numbers from saved descriptions in the local database.

Run `npm run backfill -- --cache-only` to regenerate the ended-auction SQL from the saved live responses without network access. The existing SQL headers identify the cached rounds. Restart `npm run local` to import the refreshed outcomes. Use `--out <directory>` to stage the regenerated SQL elsewhere.

For isolated, offline testing, run `npm run local -- --persist-to .local-test --port 8790 --no-sync`.

## Sign-in and alerts

The local feed is open. To save searches, choose **Sign in** and request a link. With both Gmail settings empty, the sign-in link appears in the UI and Worker log on `localhost` and `127.0.0.1`. Open the link and press **Confirm sign-in** within 15 minutes. Test mail and alerts appear in the Worker log in console mode. With `--no-sync`, the local runner skips its automatic ticks. Run the alert tick manually on that instance with the command below.

```powershell
Invoke-WebRequest -Method Post -Uri http://127.0.0.1:8790/cdn-cgi/handler/scheduled -Headers @{ Origin = 'http://127.0.0.1:8790' }
```

In the feed, **Save this search** copies the current filters. Saved searches can be edited, paused or deleted under **Saved searches**. Alerts consider new active items and use the latest bid or the starting price if nobody has bid. Items that gain descriptions later can still match. Resuming a paused search can pick up items that are still active. Test and alert emails share a per-account limit of eight send attempts per UTC day. Failed alerts retry with backoff, up to five failed attempts.

## Estimates and Deals

**Deals** ranks active lots by the gap between the latest bid or starting price and the estimate. Low-confidence estimates can be included with the page toggle. Open a lot to see its sources and use the max-bid helper. Signed-in users can enter a private valuation for any lot, including a value looked up separately for a vehicle.

Under **Account**, opt into **Under-value alerts** to get one email per qualifying lot. The defaults are a bid below 60% of the estimate and an end time within 120 minutes. You can limit alerts to a category or a saved search. The shared daily mail budget reserves two attempts for under-value alerts while they are enabled.

Automatic estimates use the auctioneer’s starting price, strict comparisons with confirmed local sales, and Auctionet for selected categories. Set both `TRADERA_APP_ID` and `TRADERA_APP_KEY` in your private Worker environment to enable optional Tradera suggestions. These are stored only as part of the current estimate for active lots. A manual scheduled tick with `--no-sync` processes local valuations and mail using the configured mailer. [Offline valuation survey](docs/valuation-survey.md)

## Favourites, digest and planning

Sign in to star lots and set a private maximum bid. Under **Account**, set how long before closing to receive a reminder. The default is 120 minutes. An actual bid above your maximum sends a separate reminder, which can re-arm when you raise the maximum and a bid crosses it again. The shared mail budget reserves attempts for favourite reminders.

Enable the daily digest under **Account** and select **Daily digest** on any saved searches you want to include. From 08:00 Stockholm time, it combines new matches, favourites closing within 24 hours and the strongest medium- or high-confidence deals. An empty digest sends no email. The digest shows up to 24 new matches and five deals. Additional unsent matches can roll into another morning.

Use **Map** to choose a home point, then sort by nearest pickup or set a maximum straight-line distance in the feed filters. The point is stored in your browser. The map uses OpenStreetMap tiles and the scheduled job caches pickup geocodes from Nominatim. Favourites with a dated pickup are grouped by place and day with current bid totals. The lot detail offers calendar downloads for usable dates and lists confirmed comparable sales when available.

## Gmail and cloud configuration

1. Use a dedicated Gmail account. Enable 2-Step Verification in its Google Account security settings, then create an App Password for the auction browser.
2. For local SMTP, use the keys in `.dev.vars.example` in your private, ignored Wrangler dev variables file. Set `GMAIL_USER` to the dedicated address and `GMAIL_APP_PASSWORD` to its app password. Add comma-separated addresses to `INVITED_EMAILS` to restrict local sign-in.
3. Before hosting on Cloudflare, set the Worker secrets from the project directory. Enter the values at the prompts.

```powershell
npx --no-install wrangler secret put GMAIL_USER
npx --no-install wrangler secret put GMAIL_APP_PASSWORD
npx --no-install wrangler secret put INVITED_EMAILS
npx --no-install wrangler secret put PUBLIC_URL
```

Set `PUBLIC_URL` to the site's HTTPS origin. Apply the D1 migrations to the target database. In the cloud, sign-in requires an invitation and the feed API requires a session. An empty invite list allows nobody. Keep the local-mode variables out of the cloud configuration.

Run `npm test`, `npm run typecheck`, and `npm run build` to verify changes.
