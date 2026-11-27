#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
#  GitHub lines-of-code dashboard: one-shot setup
#
#    ./setup.sh           install, ask for your token, then run and/or deploy
#    ./setup.sh local     start the dashboard at http://localhost:3000
#    ./setup.sh deploy    deploy to Vercel (sets the env vars for you)
#    ./setup.sh all       deploy to Vercel, then run locally
#    ./setup.sh config    only (re)write .env.local
#
#  Needs: Node.js 20.9+, npm, bash (macOS / Linux / WSL / Git Bash on Windows).
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail
cd "$(dirname "$0")"

MODE="${1:-}"
ENV_FILE=".env.local"

if [ -t 1 ]; then
  B=$'\033[1m'; G=$'\033[32m'; Y=$'\033[33m'; R=$'\033[31m'; D=$'\033[2m'; N=$'\033[0m'
else
  B=''; G=''; Y=''; R=''; D=''; N=''
fi
say()  { printf '%s\n' "$*"; }
step() { printf '\n%s==> %s%s\n' "$B" "$*" "$N"; }
ok()   { printf '%s✓%s %s\n' "$G" "$N" "$*"; }
warn() { printf '%s!%s %s\n' "$Y" "$N" "$*"; }
die()  { printf '%s✗ %s%s\n' "$R" "$*" "$N" >&2; exit 1; }

ask() { # ask "Question" "default"  → sets REPLY
  local q="$1" def="${2:-}" ans=""
  if [ -n "$def" ]; then read -r -p "$q [$def]: " ans || true; else read -r -p "$q: " ans || true; fi
  REPLY="${ans:-$def}"
}
yes_no() { # yes_no "Question" Y|N
  local q="$1" def="${2:-Y}" ans="" hint="y/N"
  if [ "$def" = "Y" ]; then hint="Y/n"; fi
  read -r -p "$q [$hint]: " ans || true
  ans="${ans:-$def}"
  case "$ans" in [Yy]*) return 0 ;; *) return 1 ;; esac
}
env_get() { # read KEY from .env.local, without quotes
  if [ -f "$ENV_FILE" ]; then
    grep -E "^$1=" "$ENV_FILE" | tail -n 1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//' -e 's/\\\$/$/g' || true
  fi
}
node_eval() { node --input-type=commonjs -e "$1"; }

case "$MODE" in
  ""|local|deploy|all|config) ;;
  -h|--help|help) sed -n '3,12p' "$0" | sed -E 's/^# ? ?//'; exit 0 ;;
  *) die "Unknown option '$MODE'. Use: ./setup.sh [local|deploy|all|config]" ;;
esac

# ── 1. Node ──────────────────────────────────────────────────────────────────
step "Checking Node.js"
command -v node >/dev/null 2>&1 || die "Node.js 20.9 or newer is required. Install it from https://nodejs.org, then re-run."
command -v npm  >/dev/null 2>&1 || die "npm wasn't found (it comes with Node.js)."
NODE_VER="$(node -p 'process.versions.node')"
node_eval 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>20||(a===20&&b>=9)?0:1)' \
  || die "Node $NODE_VER is too old; Next.js 16 needs 20.9 or newer. Update from https://nodejs.org"
ok "Node $NODE_VER"

# ── 2. Dependencies ──────────────────────────────────────────────────────────
step "Installing dependencies"
if [ -d node_modules/next ] && [ -f node_modules/.package-lock.json ] && [ ! package.json -nt node_modules/.package-lock.json ]; then
  ok "Already installed"
else
  npm install --no-fund --no-audit
  ok "Installed"
fi

# ── 3. Configuration (.env.local) ───────────────────────────────────────────
TOKEN="$(env_get GITHUB_TOKEN)"
DEFAULT_USER="$(env_get DEFAULT_GITHUB_USER)"
PASSWORD="$(env_get DASHBOARD_PASSWORD)"
EXCLUDED="$(env_get EXCLUDED_REPOS)"

configure=1
if [ -n "$TOKEN" ]; then
  if [ "$MODE" = "local" ] || [ "$MODE" = "deploy" ] || [ "$MODE" = "all" ]; then
    configure=0
    ok "Using existing $ENV_FILE"
  else
    step "Configuration"
    if yes_no "Found $ENV_FILE with a token. Keep it?" Y; then configure=0; fi
  fi
fi

if [ "$configure" = "1" ]; then
  step "GitHub token"
  say "Create a read-only fine-grained token (takes a minute):"
  say "  1. Open ${B}https://github.com/settings/personal-access-tokens/new${N}"
  say "  2. Resource owner: your account. Expiration: up to you."
  say "  3. Repository access: ${B}All repositories${N} (or pick the ones to count)."
  say "  4. Permissions → Repositories → ${B}Contents: Read-only${N} (Metadata is added automatically)."
  say "  5. Generate, copy, and paste it below. The input is hidden."
  say "${D}  Org repos need a token for that org, or a classic token with the 'repo' scope. See README.${N}"
  while :; do
    read -r -s -p "GitHub token: " TOKEN || true
    printf '\n'
    TOKEN="$(printf '%s' "$TOKEN" | tr -d '[:space:]')"
    if [ -z "$TOKEN" ]; then warn "No token entered."; continue; fi
    if ! printf '%s' "$TOKEN" | grep -Eq '^[A-Za-z0-9_]+$'; then warn "That doesn't look like a GitHub token (letters, digits and _ only)."; continue; fi
    break
  done

  LOGIN=""
  if command -v curl >/dev/null 2>&1; then
    RESP="$(printf 'Authorization: Bearer %s\n' "$TOKEN" | curl -sS -H @- -H 'User-Agent: github-loc-tracker-setup' \
      -H 'Accept: application/vnd.github+json' -w '\n%{http_code}' https://api.github.com/user 2>/dev/null || true)"
    CODE="${RESP##*$'\n'}"
    BODY="${RESP%$'\n'*}"
    if [ "$CODE" = "200" ]; then
      LOGIN="$(printf '%s' "$BODY" | node_eval 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(JSON.parse(s).login||"")}catch{}})')"
      ok "Token works. It belongs to @$LOGIN"
    elif [ "$CODE" = "401" ]; then
      die "GitHub says that token is invalid (401). Create a new one and run ./setup.sh again."
    else
      warn "Couldn't verify the token (HTTP ${CODE:-no response}). Continuing anyway."
    fi
  fi

  step "Dashboard settings"
  ask "GitHub username to show by default" "${LOGIN:-$DEFAULT_USER}"
  DEFAULT_USER="$(printf '%s' "$REPLY" | sed -E 's#^(https?://)?(www\.)?github\.com/##; s#/.*$##; s#^@##')"

  say ""
  say "Once deployed, anyone with the link could see your private repo names and line counts."
  if yes_no "Protect the dashboard with a password?" Y; then
    GEN="$(node_eval 'process.stdout.write(require("crypto").randomBytes(12).toString("base64url"))')"
    while :; do
      ask "Password (press Enter to use this generated one)" "$GEN"
      PASSWORD="$REPLY"
      case "$PASSWORD" in
        *\"*|*\\*|*\#*|*$'\n'*) warn "Please avoid \" \\ and # in the password." ;;
        *) break ;;
      esac
    done
  else
    PASSWORD=""
  fi

  ask "Repos to leave out by default, comma-separated (optional, e.g. dotfiles,old-*)" "$EXCLUDED"
  EXCLUDED="$(printf '%s' "$REPLY" | tr -d '[:space:]')"

  umask 077
  {
    printf '# Written by setup.sh. Keep this file private (it is in .gitignore).\n'
    printf 'GITHUB_TOKEN=%s\n' "$TOKEN"
    printf 'DEFAULT_GITHUB_USER=%s\n' "$DEFAULT_USER"
    if [ -n "$PASSWORD" ]; then printf 'DASHBOARD_PASSWORD="%s"\n' "${PASSWORD//\$/\\\$}"; fi
    if [ -n "$EXCLUDED" ]; then printf 'EXCLUDED_REPOS=%s\n' "$EXCLUDED"; fi
  } > "$ENV_FILE"
  ok "Saved $ENV_FILE"
  if [ -n "$PASSWORD" ]; then say "   Dashboard password: ${B}$PASSWORD${N}  (you'll type it once per browser)"; fi
fi

# ── 4. Self-test (offline, no token used) ────────────────────────────────────
step "Running the built-in tests"
if npm test --silent >/tmp/loc-tracker-tests.log 2>&1; then
  ok "All tests passed"
else
  warn "Some tests failed. Details in /tmp/loc-tracker-tests.log (the app may still work)."
fi

# ── 5. Run / deploy ─────────────────────────────────────────────────────────
if [ -z "$MODE" ]; then
  say ""
  say "What next?"
  say "  1) Run it locally (http://localhost:3000)"
  say "  2) Deploy to Vercel"
  say "  3) Deploy to Vercel, then run locally"
  say "  4) Nothing for now"
  ask "Choose" "1"
  case "$REPLY" in 1) MODE=local ;; 2) MODE=deploy ;; 3) MODE=all ;; *) MODE=config ;; esac
fi

FAILED_ENV=0
VC=(npx --yes vercel@latest)

set_env() { # set_env NAME VALUE → Vercel production env var
  local name="$1" val="$2"
  if [ -z "$val" ]; then return 0; fi
  "${VC[@]}" env rm "$name" production --yes >/dev/null 2>&1 || true
  if printf '%s' "$val" | "${VC[@]}" env add "$name" production >/dev/null 2>&1; then
    ok "Set $name"
  else
    warn "Couldn't set $name automatically."
    FAILED_ENV=1
  fi
}

deploy() {
  step "Deploying to Vercel"
  if ! "${VC[@]}" whoami >/dev/null 2>&1; then
    say "Log in to Vercel (it may open your browser):"
    "${VC[@]}" login
  fi
  if [ ! -f .vercel/project.json ]; then
    "${VC[@]}" link --yes
  fi
  set_env GITHUB_TOKEN "$TOKEN"
  set_env DEFAULT_GITHUB_USER "$DEFAULT_USER"
  set_env DASHBOARD_PASSWORD "$PASSWORD"
  set_env EXCLUDED_REPOS "$EXCLUDED"
  if [ "$FAILED_ENV" = "1" ]; then
    warn "Add the missing variables in Vercel → your project → Settings → Environment Variables"
    warn "(values are in $ENV_FILE), then run: npx vercel deploy --prod"
  fi
  "${VC[@]}" deploy --prod --yes
  ok "Deployed. Open the Production URL above."
  if [ -n "$PASSWORD" ]; then say "   It will ask for your dashboard password once per browser."; fi
}

run_local() {
  step "Starting the dashboard at http://localhost:3000  (Ctrl+C to stop)"
  npm run dev
}

case "$MODE" in
  local)  run_local ;;
  deploy) deploy ;;
  all)    deploy; run_local ;;
  config) say ""; ok "Setup done. Later: ./setup.sh local  or  ./setup.sh deploy" ;;
esac
