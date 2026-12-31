# Read BUDGET_HOSTNAME, ACCESS_TEAM_DOMAIN and ACCESS_AUD from a git-ignored .env, if there is one
set dotenv-load

# Show available recipes
default:
    @just --list

# Local Worker on localhost:8787 with Cloudflare Access simulated (see README)
dev: build-spa
    bunx wrangler dev scripts/dev-entry.ts --var ACCESS_TEAM_DOMAIN:dev.invalid --var ACCESS_AUD:dev

# The page alone, rebuilt as you edit, against `just dev` for its API
dev-spa:
    cd spa && bun install --frozen-lockfile && bun run dev

# Build the page into spa/dist, which the Worker serves
build-spa:
    bun run build:spa

# Run the test suites: the Worker's and the page's
test *args: build-spa
    bunx vitest run {{args}}
    cd spa && bun run test

# Typecheck the Worker and the page
check:
    bun install --frozen-lockfile
    bunx tsc --noEmit
    cd spa && bun install --frozen-lockfile && bun run check

# Deploy by hand, the break-glass path: needs BUDGET_HOSTNAME, ACCESS_TEAM_DOMAIN and ACCESS_AUD set
deploy: check test
    #!/usr/bin/env bash
    set -euo pipefail
    : "${BUDGET_HOSTNAME:?}" "${ACCESS_TEAM_DOMAIN:?}" "${ACCESS_AUD:?}"
    bunx wrangler deploy \
        --domain "$BUDGET_HOSTNAME" \
        --var "ACCESS_TEAM_DOMAIN:$ACCESS_TEAM_DOMAIN" \
        --var "ACCESS_AUD:$ACCESS_AUD"
