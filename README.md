# budget

A small private web app for a household to track money together. Each person
uploads the exports their banks already provide; the app parses and dedupes
them, links transfers between the household's own accounts so they are not
counted as spending, and asks only about what it cannot work out. Sorting
happens in one shared live inbox, so an item answered by one person is
answered for everyone. A dashboard shows the month, quarter and year against
a budget, and a simple view estimates the month ahead.

It runs on Cloudflare Workers with a Durable Object holding the household's
data, behind Cloudflare Access.

Status: design stage. Nothing is built yet.

## Working on it

There are no pull requests or releases. Push to `main`; when the checks pass,
the same workflow deploys.

## Data never goes in this repository

This repository is public. Bank exports, statements, real payees, names,
addresses and account numbers do not belong in it, including in tests and
fixtures. Test data is invented.
