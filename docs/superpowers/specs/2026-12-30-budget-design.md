# budget: design

Status: awaiting approval. An approved clickable mockup exists but is kept
out of this repository; the builder is given it separately as a local file.
Where this document and the mockup disagree, this document wins.

## Intent

Two people who share a household want to track money together. Once a month
they sit side by side, each on a laptop, download the exports their own banks
already provide, upload them, and sort what the app could not work out. They
want one combined picture of the month against a budget, and they want the
sitting to take an hour, not an evening.

The need came from doing this by hand once. The hard parts were not charts.
They were: seven different export formats, transactions that appear in more
than one file, transfers between their own accounts being counted as spending,
bank categories that were wrong, and payees only the two of them could
identify. The app exists to remove that work and remember the answers.

## Goals

1. Uploading is effortless and safe to repeat. Any person can upload any file
   any number of times and each transaction exists once.
2. Money moving between the household's own accounts is never counted as
   spending.
3. A question is asked once. An answer becomes a rule that sorts past and
   future transactions from that payee.
4. Both people work in one live inbox. An item answered by one is answered for
   both, and each can see which item the other is on.
5. The dashboard separates recurring spending from one-off purchases, per
   month, quarter and year, against a budget line, in either currency.
6. A simple view estimates next month from known bills and recent averages.

## Non-goals

- Connecting to banks. Files are uploaded by hand.
- More than one household, or more than a handful of users.
- Phone layouts. Laptop widths only (1024 and up).
- Working offline.
- Investments, net worth, or tax reporting.
- Splitting one transaction across categories.
- User-defined categories. The list is fixed for the first version.
- Forecasting beyond the arithmetic described under "Next month".

## Anti-goals

These would make it a failure even if everything else works.

- Real financial data, names, payees, addresses, account numbers or bank
  definitions in this repository, including tests, fixtures, logs and CI
  output. The repository is public.
- A transaction counted twice, or a real repeated transaction dropped as a
  duplicate.
- A file that is partly imported.
- Anything filed by an AI model without a person confirming it.
- Two people answering the same question and both answers being kept.

## Constraints

- Cloudflare Workers, with one Durable Object holding the household's data in
  its SQLite storage. Original uploads are kept in R2.
- Behind Cloudflare Access. The Worker verifies the Access token on every
  request and WebSocket upgrade and takes the user's identity from it. There
  is no other login.
- TypeScript, Bun, Vitest, Wrangler, and a Svelte 5 single-page app served by
  the Worker, matching the owner's existing Worker project.
- No pull requests and no releases. A push to `main` runs the checks and, if
  they pass, the same workflow deploys. Workflows follow the owner's baseline:
  actions pinned to a commit SHA with the tag in a comment, `permissions:
  contents: read`, `timeout-minutes` on every job, `ubuntu-24.04`, deploys
  queued and never cancelled.
- Deploy needs the secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
- The hostname, the Access team domain and the Access audience tag identify
  the household, so they are never committed. The committed Wrangler config
  has no route and no Access values; the workflow supplies them at deploy time
  from repository secrets (`BUDGET_HOSTNAME`, `ACCESS_TEAM_DOMAIN`,
  `ACCESS_AUD`) and must not print them. The owner creates the Access
  application, the DNS record and the secrets; the build documents the steps
  in the README without the values. The R2 bucket and Durable Object are
  created by the deploy.
- Money is stored as integers in the minor unit of its own currency. Two
  currencies are in use; the design must not assume which two.

## Approaches considered

**Where the shared state lives**

1. One Durable Object for the household, browsers connected by WebSocket.
   Every write passes through one object in order, so duplicates cannot
   happen, and changes reach both screens at once. Chosen.
2. D1 with a version on each inbox item and a refresh every few seconds.
   Prevents duplicates but shows the other person's work late and gives no
   presence.
3. A small always-on server with SQLite and server-sent events. Live, with an
   ordinary database file, but it brings its own hosting, access control and
   backups.

Chosen because two users and a few hundred transactions a month is the size a
single object handles well, and access control and storage are already in
place on Cloudflare.

**Where bank formats live**

1. Definitions as data, stored in the app. Chosen.
2. Parser code in a private repository pulled in at build time. Rejected:
   public CI would depend on a private repository and could leak names.
3. Parser files kept only on a laptop and deployed from there. Rejected: it
   gives up deploy on push.

## How it works

### People and settings

Anyone who passes Access is a member of the household. A settings screen
(not in the mockup) holds: a display name per person, the budget line and its
currency, the one-off allowance, the two currencies, the accounts, the bank
format definitions, and the rules. Definitions and rules can be exported and
imported as JSON, which is also how the household's starting rules are loaded.
None of this is in the repository.

### Accounts

An account has a name, an owner, a currency and a kind (current, savings,
credit card, transfer service). Transactions belong to one account. A
transfer service that holds balances in two currencies is two accounts, one
per currency. An account is read by one definition at a time, so it has one
way of identifying transactions; a second format for the same account is not
supported in the first version and the upload is refused with that reason.

### Bank format definitions

A definition is data, not code. It says how to recognise a file and how to
read it, by naming generic helpers that live in the codebase and giving their
settings. The repository contains the helpers, the contract, and one invented
example definition with an invented fixture. The starting helpers:

- Unpack: a zip holding several files, each matched to its own definition.
- Find the table: skip a preamble until the header row, stop at a footer.
- Split rows: comma-separated with quoting, or padded fixed-width text.
- Dates: a named format per definition, with or without a time.
- Numbers: digits grouped in threes, or in twos after the first three, currency symbols, blank as zero.
- Amount sign: one signed column; separate debit and credit columns; or an
  amount with a debit/credit flag; with an option to flip the sign.
- Identity: which columns identify a transaction (see "Duplicates").
- Pending: a status column whose pending rows are replaced once posted.
- Recognise: match on header names or a text pattern in the first lines.

- Other side: optional columns giving the amount, currency and exchange rate
  of the other side of a conversion, and a fee, when a row carries them.

A helper is described by what it does to a file, never by which bank needed
it. A format the helpers cannot express means adding a generic helper.

The first version reads text only: comma-separated files, plain text files,
and zips of those. Spreadsheet workbooks, PDFs and password-protected files
are rejected as unrecognised. Where the mockup mentions XLS, ignore it.

Definitions are written by the owner in settings. The settings screen can
test a definition against a file and show the transactions it would produce
without importing anything.

The helpers must cover these shapes, which are the ones the household's
exports have, described without naming their sources:

1. A clean comma-separated file: header on the first line; ISO dates; one
   signed amount column; a status column with pending and posted rows; no
   transaction ID, reference or balance. Spending is positive in one account
   and negative in another, so the sign option is per definition.
2. A quoted comma-separated file: header on the first line; month/day/year
   dates; separate withdrawal and deposit columns with a currency symbol and
   Western digit grouping; a running balance column.
3. A quoted comma-separated file with about a dozen preamble lines holding
   account details, then a header row, then a footer of notes; day-month-year
   dates with a time; an amount column with digits grouped in twos after
   the first three and a separate debit/credit flag; a reference column; a running balance.
4. A text file with a blank first line and comma-separated columns padded
   with spaces to fixed widths; two-digit-year dates; separate debit and
   credit columns; a reference column; a closing balance.
5. A zip of two comma-separated files, one per currency balance of a
   transfer service; each row has its own transaction ID, a signed amount, a
   running balance, and on conversion rows the exchange rate and the amount
   delivered in the other currency; fees appear as their own rows.

### Upload

One or many files, including zips, by drop or file picker. Each file is
matched to a definition and an account. If a definition could belong to more
than one account, the person is asked which. The result is reported as "N
transactions: X new, Y already here". A file that matches no definition, or
that fails to parse anywhere, is rejected whole with a plain reason and
imports nothing. The original bytes are stored in R2 with who uploaded them
and when. The upload screen also shows which accounts have no file yet for
the month.

### Duplicates

Identity is per account and comes from the definition, in this order of
preference: the bank's own transaction ID; a reference number; the running
balance together with date and amount; and, when the bank gives none of
these, counting. Counting means: for a given date, amount and description,
the account holds as many transactions as the largest count seen in any one
file. That keeps seven identical charges on one night as seven and still
ignores a second upload of the same file. A pending transaction is replaced
by its posted version when one arrives with the same amount within a few
days, even if the description changed.

### Transfers

After each upload the app looks for pairs across the household's accounts:
an outflow from one and an inflow to another, close in date, equal in amount
or equal after conversion at a plausible rate. Card payments, top-ups of a
transfer service and its payouts, and moves between a person's own accounts
are all this shape, and a transfer can be a chain of more than two legs.
Confident matches are linked without asking and listed on the upload screen.
Uncertain ones become inbox questions answered yes or no. Linked transfers
are excluded from spending. A cross-currency link records the exchange rate
stated on the row when there is one, otherwise the ratio of the two amounts.

Matching runs again after every upload, over everything, so the two sides can
arrive in any order. A transfer link outranks a category: if a transaction
was already filed by a rule or an answer and its other side later arrives,
it becomes a transfer and leaves spending; the rule itself is kept.

When the other side will never be uploaded (an account the household does
not track), the inbox answer "Our own money" marks the transactions as
transfers and creates a rule of that kind for the payee.

Fees charged by a transfer service are their own transactions. They are
spending, not part of the transfer.

### Inbox

The inbox holds only what needs a person: payees no rule covers, and
uncertain transfers. Money coming in is asked about in the same way as money
going out, with different choices (see "Money coming in"). For a payee the item shows the raw bank text, a cleaned
name that can be edited, the matching transactions, a suggested category when
there is one, the category list, and a one-off toggle. Confirming files every
matching transaction and creates a rule for that payee, unless one-off is on,
in which case only these transactions are filed and no rule is made. Either
person can undo any answer, which restores the item and removes the rule.
Rules can be listed and deleted in settings; deleting a rule returns the
transactions it filed to the inbox, except those a person has since changed
by hand. The keyboard flow in the mockup is part of the design.

Any single transaction can be corrected from the transactions screen: change
its category, mark it one-off or not, mark it as a transfer, or unlink a
transfer the app linked. A correction made by hand outranks rules and
automatic linking and is never overwritten by them.

Categories: Groceries, Eating out, Transport, Health, Shopping, Utilities,
Subscriptions, Building fees, Home loan, Other. Bank and transfer fees go
under Other.

### Money coming in

An inflow that is not a transfer is one of: income (pay, interest, cashback,
gifts), or a refund or reversal of earlier spending. For a new inflow payee
the inbox offers Income, Refund, and Our own money. Income is not spending;
the dashboard shows it for the period beside spending, with the difference.
A refund is filed under a category and reduces that category's spending in
the month the refund arrived. When an inflow matches an earlier outflow to
the same payee for the same amount within a few days, the app treats it as a
reversal of that payment without asking, and the "needs attention" list says
that the payment was reversed.

### Live collaboration

Each browser holds a WebSocket to the Durable Object. All writes go through
the object, which applies them in order and broadcasts the result. Answering
an item that is already answered is refused and the client shows what the
other person chose. Presence shows who is connected and which inbox item each
person has open; it appears only while the other person is connected.

### Currency

A transaction keeps its own currency. Totals are shown in either currency
with a switch. The rate for a month is the average rate the household
actually achieved on its cross-currency transfers that month (all received over
all sent); if there were
none, the most recent month that had one; if there has never been one, a rate
entered in settings.

### Dashboard

Month, quarter and year, in either currency: total spending against the
budget line; recurring, one-off and still-to-sort as separate parts of that
total; spending by category; the last six months; one-off purchases listed;
and a short "needs attention" list (money still to sort, uncertain transfers,
accounts with no file, a payment that was reversed).
Unsorted money counts toward the total as soon as it is uploaded. An
uncertain transfer does not count until someone answers no. One-offs count
against the budget line, and recurring spending alone is shown beside it. The
budget for a quarter or year is the monthly line times the months in it.

### Next month

Known recurring bills expected next month, each of which can be unticked;
a three-month average for everyday categories; a one-off allowance; and the
total against the budget line. A payee is treated as a known bill when it has
appeared in each of the last three complete months at a similar amount. A
month that is not over yet is not one of the three.

### Transactions

A filterable list of everything, showing category, one-off, transfer links
and the source file.

### Suggestions from a model (second phase)

After rules, inbox and dashboard work without it, a model may suggest a
cleaned name and category for a new payee. It only suggests; a person
confirms. It sits behind one small interface so the provider can be chosen
later, it is off unless configured, and it is sent the payee text and amount
only, never account numbers or uploaded files.

### Backups

A scheduled job exports the whole database to R2 daily and keeps thirty days.

## Build order

1. Skeleton: Worker, Durable Object, Access check, SPA shell, check-then-deploy
   workflow.
2. Definitions, helpers, upload, duplicates, with invented fixtures.
3. Transfers.
4. Rules, inbox, live collaboration, undo.
5. Dashboard, transactions, currency.
6. Next month, settings import and export, backups.
7. Model suggestions.

## Testing

Every helper and the duplicate and transfer logic are tested with invented
fixtures under `test/fixtures/`. Required cases: the same file uploaded
twice; overlapping date ranges; identical transactions on one day; a pending
row that posts with a different description; a three-leg cross-currency
transfer with a separate fee row; a transfer whose second side is uploaded
after the first was filed; a refund; a reversed payment; a hand correction
surviving a rule change; and two clients answering the same inbox item at
once.

## Left to the builder

- The database schema and the WebSocket message format.
- The exact JSON shape of a definition and of a rule, provided the helper
  list above can be expressed.
- Thresholds for transfer matching and for what counts as a confident match.
- How payee text is normalised into a cleaned name before any model is
  involved.
- File and module layout, and the SPA's component structure.
- Visual details not settled by the mockup, including the settings screen.
