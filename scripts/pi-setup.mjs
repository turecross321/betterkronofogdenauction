// Run this yourself in your own terminal, from the project folder. It finishes the Raspberry Pi setup:
// writes the secrets straight into the stack's .env on the Pi and registers the GitHub runner as gitlab-runner.
// Gmail and Tradera values come from .dev.vars; the other keys are asked for. Nothing is printed or saved here.
import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { Writable } from 'node:stream'
import { parseArgs, parseEnv } from 'node:util'

const { values } = parseArgs({ options: {
  host: { type: 'string', default: 'ture@192.168.1.180' },
  key: { type: 'string', default: join(homedir(), '.ssh', 'wtf_bro') },
  'env-file': { type: 'string', default: '.dev.vars' },
  'dry-run': { type: 'boolean', default: false },
} })

const local = parseEnv(await readFile(values['env-file'], 'utf8'))

let muted = false
const output = new Writable({ write(chunk, _, done) { if (!muted) process.stdout.write(chunk); done() } })
const input = createInterface({ input: process.stdin, output, terminal: Boolean(process.stdin.isTTY) })
const lines = input[Symbol.asyncIterator]()
async function ask(label) {
  process.stdout.write(`${label} (stays hidden), then Enter: `)
  muted = true
  const value = (await lines.next()).value?.trim() ?? ''
  muted = false
  process.stdout.write('\n')
  return value
}

function run(script) {
  if (values['dry-run']) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const child = spawn('ssh', ['-i', values.key, '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes', values.host, 'bash -s'],
      { stdio: ['pipe', 'inherit', 'inherit'] })
    child.on('error', reject)
    child.on('exit', code => code === 0 ? resolve() : reject(new Error(`The Pi step failed (exit ${code})`)))
    child.stdin.end(script)
  })
}

// Values go inside single quotes in both the .env file and the shell, so quotes and line breaks are refused.
function safe(name, value) {
  if (!value) throw new Error(`${name} is empty; nothing was changed`)
  if (/['\r\n\\]/.test(value)) throw new Error(`${name} contains a quote, backslash or line break`)
  return value
}

const tunnel = (await ask('Paste the Cloudflare tunnel token (or the whole command containing it)')).match(/eyJ[A-Za-z0-9+/=_-]{20,}/)?.[0]
const env = {
  PUBLIC_URL: 'https://kronofogden.ture.fish',
  TUNNEL_TOKEN: safe('The tunnel token', tunnel),
  TURNSTILE_SITE_KEY: safe('The Turnstile site key', await ask('Paste the Turnstile site key')),
  TURNSTILE_SECRET_KEY: safe('The Turnstile secret key', await ask('Paste the Turnstile secret key')),
}
for (const name of ['GMAIL_USER', 'GMAIL_APP_PASSWORD', 'TRADERA_APP_ID', 'TRADERA_APP_KEY']) {
  env[name] = safe(`${name} in ${values['env-file']}`, local[name]?.trim())
}
console.log('On GitHub open betterkronofogdenauction-deploy > Settings > Actions > Runners > New self-hosted runner.')
console.log('You only need the token shown after --token in the "Configure" box.')
let token = await ask('Paste the runner registration token (leave empty if the runner is already set up)')
token = token.match(/--token\s+([A-Z0-9]+)/i)?.[1] ?? token
if (token && !/^[A-Z0-9]{20,}$/i.test(token)) throw new Error('That does not look like a runner registration token')
input.close()

console.log('Writing settings to the Pi:', Object.keys(env).join(', '))
await run(`set -eu
sudo -n -u gitlab-runner sh -c 'umask 077; cat > /srv/stacks/kronofogden/.env' <<'ENVFILE'
${Object.entries(env).map(([name, value]) => `${name}='${value}'`).join('\n')}
ENVFILE
echo "Settings written."
`)

console.log('Setting up the GitHub runner (downloads the official runner from github.com/actions/runner).')
await run(`set -eu
sudo -n -u gitlab-runner -H bash -s <<'RUNNER'
set -eu
dir="$HOME/actions-runner-kronofogden"
mkdir -p "$dir" && cd "$dir"
if [ ! -f .runner ]; then
  [ -n '${token}' ] || { echo "No runner yet: run this again with a registration token."; exit 1; }
  if [ ! -x config.sh ]; then
    release=$(curl -fsSL https://api.github.com/repos/actions/runner/releases/latest)
    read -r url digest <<<"$(printf '%s' "$release" | python3 -c 'import json,sys; a=next(a for a in json.load(sys.stdin)["assets"] if a["name"].startswith("actions-runner-linux-arm64-") and a["name"].endswith(".tar.gz")); print(a["browser_download_url"], a.get("digest") or "")')"
    curl -fsSL -o runner.tar.gz "$url"
    if [ -n "$digest" ]; then echo "\${digest#sha256:}  runner.tar.gz" | sha256sum -c -; fi
    tar xzf runner.tar.gz && rm runner.tar.gz
  fi
  ./config.sh --unattended --url https://github.com/turecross321/betterkronofogdenauction-deploy \\
    --token '${token}' --labels kronofogden --name "$(hostname)-kronofogden" --replace
fi
RUNNER
cd "$(getent passwd gitlab-runner | cut -d: -f6)" 2>/dev/null || true
sudo -n sh -c 'cd ~gitlab-runner/actions-runner-kronofogden && { [ -f .service ] || ./svc.sh install gitlab-runner; } && ./svc.sh start && ./svc.sh status | head -5'
`)
console.log(values['dry-run'] ? 'Dry run only: the Pi was not touched.' : 'Done. Tell Claude, so the first deploy can be checked.')
