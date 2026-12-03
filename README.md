# Auction overview

Run `npm run local` from the checkout, then open <http://127.0.0.1:8787>. Use the project's Node version via fnm on Windows.

The command applies D1 migrations, imports new or changed `.backfill/live/sql/*.sql` files by SHA-256, builds the UI, and starts Wrangler with the local database in `.wrangler/state`. It runs a sync at startup and once a minute while the server is running (every 10 s while item descriptions and images are still being fetched). Use Ctrl+C to stop it. Restart to pick up exports that the backfill writes after startup.

For isolated, offline testing, run `npm run local -- --persist-to .wrangler/feed-test --port 8790 --no-sync`.

Run `npm test`, `npm run typecheck`, and `npm run build` to verify changes.
