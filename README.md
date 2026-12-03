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
