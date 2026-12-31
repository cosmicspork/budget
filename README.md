# budget

A small private web app for a household to track money together. Each person
uploads the exports their banks already provide; the app parses and dedupes
them, links transfers between the household's own accounts so they are not
counted as spending, and asks only about what it cannot work out.

It runs on Cloudflare Workers, behind Cloudflare Access. One Durable Object
holds all of the household's data, and R2 keeps the uploaded files and the
daily backups.

The screens:

- **Upload** takes `.csv` and `.txt` files, or a `.zip` of them, and says what
  was new, what was already here and what was refused. A file may be at most
  10 MB, and the files sent together 20 MB.
- **Inbox** is one shared live list of what still needs a person. An item
  answered by one person is answered for everyone, an answer makes a rule for
  next time (except for a one-off), and it can be undone.
- **Dashboard** shows the month, quarter or year against a budget.
- **Next month** estimates a month's spending from the three complete months
  before it, which it names. A month that is not over yet is not one of them. It
  says when one of the three has no transactions, as the estimate is then too low
  to compare with the budget.
- **Transactions** lists everything and lets you correct any of it.
- **Settings** holds names, currencies and the budget, accounts, bank formats,
  rules, export and import, and the backups.

## Working on it

You need [Bun](https://bun.sh) and [just](https://just.systems).

```sh
bun install
just dev        # build the page, then a local Worker on http://localhost:8787
just dev-spa    # the page alone on Vite, using `just dev` for its API
just check      # typecheck the Worker and the page
just test       # build the page, then run the Worker's and the page's tests
```

`just dev` runs the real Worker behind `scripts/dev-entry.ts`, which stands in
for Cloudflare Access and signs you in as an invented address. The deployed
Worker does not include it. It takes no backups, since it has no scheduled
handler.

## Bank formats

The app knows no bank. How to read each kind of export is a format, written and
tested on the settings screen and stored with the household's data. Formats
describe your banks, so they are never committed here.
[docs/definitions.md](docs/definitions.md) explains how to write one.

## Deploying

There are no pull requests or releases. Push to `main`; when the checks pass,
the same workflow deploys, as long as the repository variable `DEPLOY_ENABLED`
is `true`. Until then nothing deploys. If `main` has moved on by the time a run
has passed its checks, it deploys nothing and leaves it to the newer one.

Do the first deploy by hand, before setting `DEPLOY_ENABLED`: run `just deploy`
(see [below](#deploying-by-hand)), so that you can see what Wrangler says and
answer what it asks. It creates the Durable Object and the daily cron trigger.
The app also needs an R2 bucket named `budget`. If the deploy says there is none,
create it and deploy again:

```sh
bunx wrangler r2 bucket create budget
```

The Cloudflare account needs R2 turned on. An account that has never used
Workers may also need its Workers page opened once in the dashboard, which
gives it the `workers.dev` subdomain it is asked for, though this app does not
use it.

The committed Wrangler config has no route and no Access values. Until it is
given both Access values the Worker refuses every request. Set up once:

1. A Cloudflare Access application for the app's hostname, allowing only the
   members of the household.
2. An unused hostname, with no DNS record made by hand. The deploy adds the
   custom domain and its record, and can **replace** an existing DNS record or
   another Worker's custom domain on that hostname: the workflow does so without
   asking, while `just deploy` in a terminal asks first.
3. These repository secrets:
   - `CLOUDFLARE_API_TOKEN`: allowed to edit Workers, R2 and the domain's routes
   - `CLOUDFLARE_ACCOUNT_ID`
   - `BUDGET_HOSTNAME`: the hostname, without `https://`
   - `ACCESS_TEAM_DOMAIN`: the Access team domain
   - `ACCESS_AUD`: the application's audience (AUD) tag
4. After the first deploy by hand, the repository variable `DEPLOY_ENABLED` set
   to `true`.

### Deploying by hand

The workflow hides Wrangler's output, because the logs are public and it can
contain account details. For the first deploy, and to see why a later one failed,
deploy from your own machine, where the output stays in your terminal. Copy
`.env.example` to `.env` and fill in `BUDGET_HOSTNAME`, `ACCESS_TEAM_DOMAIN` and
`ACCESS_AUD`; `just` reads that file, and git ignores it. Sign in with
`bunx wrangler login` (or set the two Cloudflare values in your environment),
then run:

```sh
just deploy
```

Do not use a bare `wrangler deploy`: it would replace the Access values with
the empty ones in the config.

### What is logged

The Worker logs only what its own code writes, which is never what a file or a
transaction holds. The log of each request is turned off in the Wrangler config,
since it would hold who was signed in. `wrangler tail` still shows requests while
it runs. People's addresses, payees and searches are sent in the body of a
request and never in its address, so they are not in other logs of addresses
either.

## Backups

Every day at 02:23 UTC the app writes everything entered into it (every table
of the database) to one object in its own R2 bucket, `backups/YYYY-MM-DD.json`,
and then deletes daily backups more than thirty days old. If the new one cannot
be written, there is no partial file, nothing old is deleted, and the cron run
shows as failed in the Cloudflare dashboard. That is the only place a failed
nightly run shows: nothing in the app says so.

There is a size limit. Once the database passes roughly 32 MiB, measured at
about 80,000 transactions, every backup fails. It fails loudly, as above, and
older backups are not deleted.

Nothing serves a backup's contents. It holds everything, so treat a copy taken
out of the bucket as you would the bank statements themselves.

### Restoring

On the settings screen, under "Daily backups", choose Restore beside the one you
want and confirm. Everything entered since it was taken is replaced, in every
open window. What was there is first saved as
`backups/before-restore-<time>-<random>.json`, which appears in the same list, so a
restore can be undone by restoring that. These snapshots are never deleted
automatically; remove old ones from the bucket yourself if you want them gone.

A restore does not bring back or change:

- **Uploaded files**, under `uploads/` in the bucket. They are not part of a
  backup. One uploaded after the backup was taken stays in the bucket with
  nothing pointing to it, and uploading it again imports it again.
- **Anything from before a change to the database's layout.** Backups cannot yet
  be restored across such a change: after an update that makes one, older backups
  and snapshots are refused. Restoring one takes the version of the app that
  wrote it.

## Data never goes in this repository

This repository is public. Real data never enters it: not in code, tests,
fixtures, logs, commit messages or issues. That covers bank exports,
statements, bank formats, payees, names, places, addresses, account numbers,
hostnames and Access values. Test data is invented.
