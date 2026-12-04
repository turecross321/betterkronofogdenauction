# Run on a Raspberry Pi

Normal setup and automatic deployment live in the private `betterkronofogdenauction-deploy` repository: follow its README.
With that setup, pushing to `main` tests the app, builds an ARM image and updates the Pi automatically. This needs the
`DEPLOY_TOKEN` Actions secret in this repository; renew it before it expires. `node scripts/pi-setup.mjs`, run from your
own computer, writes the Pi's settings and registers its runner over SSH.

The steps below build the image on the Pi instead, without GitHub Actions.

## Install Docker

Use Raspberry Pi OS 64-bit. `uname -m` should print `aarch64`. On the Pi, use the Docker Debian repository for the OS release.

```sh
sudo apt update
sudo apt install -y ca-certificates curl git
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
. /etc/os-release
printf 'deb [arch=arm64 signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/debian %s stable\n' "$VERSION_CODENAME" | sudo tee /etc/apt/sources.list.d/docker.list
sudo apt update
sudo apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker
sudo docker compose version
git clone git@github.com:turecross321/betterkronofogdenauction.git
cd betterkronofogdenauction
```

For HTTPS cloning, use `git clone https://github.com/turecross321/betterkronofogdenauction.git`. Use a checkout containing the Pi hosting files.

## Export the listings

Stop local Wrangler before taking the snapshot. On the machine with the existing D1 data, run these from the project directory using Node 24. Substitute your Pi's SSH username and address.

```sh
node scripts/pi-seed.mjs
scp data/seed/auction.sqlite pi@raspberrypi.local:~/auction-seed.sqlite
```

The script selects the local D1 database with the most listings, strips account and notification data, and writes a new SQLite file. You can pass the source `.sqlite` path to select it explicitly.

## Switch the hostname to the tunnel

1. In Cloudflare **Workers & Pages**, open the old Worker and remove `kronofogden.ture.fish` from **Settings → Domains & Routes**. Remove its cron trigger under **Settings → Triggers**, or disable or delete the Worker. Check the zone's DNS tab and clear any leftover record for this hostname before adding the tunnel route.
2. In **Cloudflare Zero Trust → Networks → Connectors → Cloudflare Tunnels**, create a **Cloudflared** tunnel. Copy its connector token from the Docker setup command.
3. Add a **Published application route** to the tunnel. Set the hostname to `kronofogden.ture.fish`, the service type to **HTTP**, and the service URL to `app:8787`. The resulting origin is `http://app:8787`.
4. On the Pi in the checkout, run `umask 077; cp .env.example .env; nano .env`. Set `PUBLIC_URL=https://kronofogden.ture.fish` and paste the connector token into `TUNNEL_TOKEN`. Fill in `GMAIL_USER`, `GMAIL_APP_PASSWORD`, `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`, `TRADERA_APP_ID` and `TRADERA_APP_KEY` from your accounts. The Turnstile widget should allow this hostname.

## Load the seed and start

```sh
sudo docker compose build app
sudo docker compose run --rm --no-deps -T --entrypoint sh app -c 'umask 077; set -C; cat > /app/data/auction.sqlite' < ~/auction-seed.sqlite
sudo docker compose up -d
sudo docker compose ps
curl -fsS https://kronofogden.ture.fish/api/status
curl -fsS 'https://kronofogden.ture.fish/api/items?limit=1'
```

Open `https://kronofogden.ture.fish` in a browser. Use `sudo docker compose logs --tail=80 app cloudflared` if either service fails to start. The import command requires an empty database location. Compose creates a persistent volume owned by the app's non-root user. Keep the app on the private Compose network so `CF-Connecting-IP` comes from the tunnel.

For an offline smoke test, set `PI_NO_SCRAPE=1` to skip auction crawling, live updates, external valuation lookups, and geocoding lookups. Leave the Gmail variables empty to disable delivery during the test. The app still runs local jobs and backups. You can also run `npm run build`, `npm run build:server`, and then `npm run start:server` using Node 24. Set `PUBLIC_URL`, `PI_NO_SCRAPE=1`, and `DATA_DIR` pointing to a directory containing a copy named `auction.sqlite`. It binds to `127.0.0.1:8787` by default.

## Update

```sh
git pull
sudo docker compose up -d --build
sudo docker compose ps
```

The app applies pending migrations at startup. Keep the Compose volume when updating.

## Restore a backup

The app makes a SQLite snapshot on the first successful scheduled check each UTC day and keeps the seven newest snapshots under `/app/data/backups`. These contain the live database, including accounts. Copy snapshots off the Pi if you need recovery after an SD card failure.

```sh
sudo docker compose exec app ls /app/data/backups
sudo docker compose stop app
backup=auction-YYYY-MM-DD.sqlite
sudo docker compose run --rm --no-deps -T --entrypoint sh app -eu -c '
  cd /app/data
  umask 077
  old=$(mktemp -d pre-restore.XXXXXX)
  test -s "backups/$1"
  cp "backups/$1" "$old/restore.sqlite"
  for file in auction.sqlite-wal auction.sqlite-shm auction.sqlite; do
    if [ -e "$file" ]; then mv "$file" "$old/"; fi
  done
  mv "$old/restore.sqlite" auction.sqlite
' sh "$backup"
sudo docker compose up -d
curl -fsS https://kronofogden.ture.fish/api/status
```

Set `backup` to an actual filename from the first command. The restore preserves the previous database in the `pre-restore.*` directory in the volume. Changes made after the selected snapshot will be absent from the restored database.
