# Bank format definitions

A definition is data that says how to recognise one kind of bank export and how
to read it. The helpers it names live in `src/parse/`. Definitions are written
in settings and are not kept in this repository; the one below is invented.

## A worked example

This file has a header on its first line, ISO dates, one signed amount column
that shows spending as positive, and a status column:

```csv
Date,Description,Amount,Status
2026-12-29,CORNER PANTRY 0412,42.15,Pending
2026-12-27,"LANTERN NOODLE HOUSE, TABLE 6",31.00,Posted
2026-12-20,PAYMENT RECEIVED THANK YOU,-250.00,Posted
2026-12-18,PAPER KITE BOOKS,18.99,Posted
2026-12-18,PAPER KITE BOOKS,18.99,Posted
```

The definition that reads it:

```json
{
  "id": "shape-1",
  "name": "Card with pending rows",
  "recognise": { "headerIncludes": ["Date", "Description", "Amount", "Status"] },
  "table": { "headerIncludes": ["Date", "Description", "Amount", "Status"], "split": "csv" },
  "columns": { "date": "Date", "description": "Description", "amount": "Amount", "status": "Status" },
  "date": "YYYY-MM-DD",
  "amount": { "style": "signed", "flip": true },
  "identity": "count",
  "pending": { "pendingValue": "Pending" },
  "minorUnits": 2
}
```

It gives five transactions. `CORNER PANTRY 0412` becomes 42.15 leaving the
account and is marked pending. The payment of -250.00 becomes money coming in.

## The settings

| Setting | Meaning |
|---|---|
| `id`, `name` | A unique key and a label. |
| `recognise` | How to tell this kind of file. At least one condition; every one given must hold for the first 4 KB. |
| `recognise.headerIncludes` | Column names that all appear on one line. |
| `recognise.textPattern` | A regular expression that one line of the text matches (the first 500 characters of each line are looked at); `^` and `$` are the start and end of the line. See [the limits on patterns](#patterns). |
| `recognise.filenamePattern` | A regular expression matching the file name (its last 255 characters), ignoring case. |
| `table.headerIncludes` | The header is the first row holding all of these. Anything above it is skipped. |
| `table.footerPattern` | A regular expression; the table ends at the first row it matches, cells joined by commas (the first 500 characters). If that row or a later one looks like a transaction (it reaches the last column named in `columns`, with a valid date in the date column), the file is refused. |
| `table.split` | `csv` (commas, with quoting; extra cells at the end of a row must be empty, and every row must have the same number of them) or `padded-csv` (commas, cells padded with spaces, no quoting). In `padded-csv`, extra cells in a row are commas in the description and are joined back into it, which needs `checkBalance` (see below); a row with fewer cells than the header is refused. If the header line ends in commas, every row must end in at least as many. |
| `columns` | Header names for `date` and `description`, and as needed `amount`, `debit`, `credit`, `flag`, `status`, `id`, `reference`, `balance`, `otherAmount`, `otherCurrency`, `rate`, `currency`. Every name given must be in the header, written without surrounding spaces. `otherAmount` and `otherCurrency` go together. |
| `columns.currency` | The column naming the currency of each row, such as `EUR`. Worth setting whenever the export has one: a file with a row in another currency than its account's is refused whole. A row with a blank cell is taken to be in the account's currency. |
| `date` | Built from `YYYY`, `YY`, `MM`, `DD`, `HH`, `mm`, `ss`; other characters are literal. `YY` means 20YY. A time is checked and dropped. |
| `amount.style` | `signed` (the `amount` column carries its sign), `debit-credit` (separate `debit` and `credit` columns), or `flag` (`amount` with a `flag` column). |
| `amount.debitFlag`, `amount.creditFlag` | For `flag`, both required: the values that mean money out and money in. Case is ignored; any other value refuses the file. |
| `amount.flip` | Reverses the sign, for files that show spending as positive. |
| `identity` | What tells two transactions apart: `id` (with the amount), `reference` or `balance` (each with date and amount) or `count` (date, amount and description, and how many rows of the file share them). |
| `pending.pendingValue` | Rows whose `status` column holds this value are pending. Case is ignored. |
| `payeePattern` | A regular expression whose first capture group is the payee within the description (its first 500 characters). Without one, or where it does not match, the payee is the description without long numbers, dates and punctuation. |
| `minorUnits` | Decimal places of the amounts, usually 2. They must be those of the currency of every account that uses the format: 0 for `JPY`, 3 for `KWD`. |
| `checkBalance` | Refuse the file unless its running balance follows from the amounts. Needs `columns.balance`, and both settings below. **Set it whenever the export has a balance column.** |
| `checkBalance.direction` | `held` (the balance rises with money coming in) or `owed` (it rises with money going out). |
| `checkBalance.order` | `oldest-first` or `newest-first`: the order of the rows in the file. |

## Two formats for one kind of file

One bank may export every account with the same header, and still show spending
as positive for a card and as negative for the rest. Write a format for each,
with the same `recognise`, and give each account its own. A file that formats of
several accounts recognise is not guessed at: the upload asks which account it
is for, and reads it with that account's format.

## Telling transactions apart

Every posted row must have what `identity` names, or the whole file is refused;
nothing weaker is used instead. A pending row needs none of it.

An `id` counts together with the amount, because some banks list a fee under the
ID of the payment it belongs to. So a posted row whose amount the bank later
changes is a second transaction.

## Patterns

`textPattern`, `filenamePattern`, `footerPattern` and `payeePattern` are regular
expressions as JavaScript has them. Some patterns take minutes to run on a short
text. To keep out the usual kinds, each is run on at most 500 characters at a
time, and a definition is refused if one of them:

- is longer than 200 characters;
- refers back to a group (`\1`, `\k<name>`) or looks behind (`(?<=`, `(?<!`);
- repeats a group that itself holds a repeat or a choice, such as `(a+)+`,
  `(a|b)*` or `(\d{2}/){2}`. A `?` inside the group counts as a repeat.
  `(?:abc)+` and `(a|b)?` are fine;
- has more than two repeats without an upper limit (`*`, `+` or `{2,}`).

This does not catch every slow pattern. Many optional parts in a row (`a?a?a?`
and on) or several wide ranges (`.{0,99}`) can still be slow, so prefer a pattern
that says exactly what it expects.

## Changing a format in use

Once an account has transactions, `identity` and `minorUnits` cannot be changed.
The rest can, and stored amounts and dates stay as they were read.

A changed `payeePattern` names the stored transactions of its accounts afresh. A
rule goes with its payee when all of that payee's transactions now have one other
name. It stays as it is when they went several ways, or when another format's
transactions still have the old name. Two rules that would end up with one payee
are joined if they file the same way. If they differ, the change is refused, and
one of them has to be deleted first.

## Pending rows

Pending rows are a snapshot of the newest export, and are never matched with
posted rows: a pending charge may post with another amount, much later, or not
at all.

- An export is the newest for its account when its latest date, over all its
  rows, is later than that of every export imported before, or when it is the
  first. On an equal date the file does not count as newer, so uploading a file
  again changes nothing.
- The newest export replaces the account's pending rows dated on or after its
  earliest date with its own.
- The pending rows of an older export are ignored.
- A pending row dated before the newest export begins stays, and the upload
  says so. An export reaching back to that date settles it.

So export a range that starts before the oldest charge still pending. A charge
that posted on or before the date it was held, in an export with nothing later
than that date, shows twice until a later export arrives.

## Checking the balance

```json
"checkBalance": { "direction": "held", "order": "oldest-first" }
```

`held` is for money in an account, `owed` for a card or a loan. Neither setting
is worked out from the file, so look at a real export and declare what it does.

Each balance must equal the next older balance plus or minus the amounts since.
Every row that is not pending must have a balance, even one that moves no
money. A pending row may lack one, and its amount then counts towards the next
balance, so if an export's balance leaves pending amounts out, do not set
`checkBalance` for it.

In `padded-csv`, a row with extra cells is read by guessing that the extra
commas belong to the description. The guess is accepted only when the balance
confirms the amount. The file is refused if `checkBalance` is not set, or if
the row is pending, is the oldest row, or comes after a row with no balance. It
is also refused, with or without `checkBalance`, if two neighbouring cells of
such a row, with no padding between them, look like one number with a thousands
separator, such as `1,250.00`.

The dates must run in the declared `order` too. Equal dates are fine; one date
going the wrong way refuses the file.

What the check catches, in any row that has a balance and an older row with a
balance:

- an amount or a balance that was read wrongly, including an amount read as zero;
- debit and credit swapped, or a wrong `flip`;
- the wrong `direction`;
- the wrong `order`, when the dates or the amounts differ.

What it does not catch:

- **The oldest row's amount and sign.** No earlier balance is there to confirm
  them.
- **Anything in a file with one row.**
- A pending row with no balance, when no later row or no earlier row has one.
- A row whose amount and balance are both read wrongly in a way that happens to
  agree.
- Reversed signs together with the wrong `direction`, which cancel out in every
  file. Reading a file does not compare `direction` with the kind of account;
  linking a definition to an account does, and requires `owed` for a credit card
  and `held` for every other kind.
- Reversed signs together with the wrong `order`, when every row has the same
  date and the amounts compared are all equal.
- Rows missing from either end of the export itself.

After writing a definition, compare a few rows with the bank's own page.

## Reading rules

- The result is always signed so that money leaving the account is negative.
- Amounts may have digits grouped in threes (`2,003.40`) or in twos after the
  first three (`1,00,001.00`), and a currency symbol. A comma used as a decimal
  point is refused. `padded-csv` has no quoting, so a grouped number there falls
  into two cells, and the file is refused where that can be seen
  ([above](#checking-the-balance)).
- A row whose amount is blank or zero is left out, as are blank lines. With
  `checkBalance` set, the row must still fit the running balance.
- The file is read whole or not at all: one bad row refuses it, with the row
  number.
- A file is read as UTF-8, or as Windows-1252 if it is not valid UTF-8.
- A file may be at most 10 MB, and the files sent together 20 MB.
- Only text is read. A zip is opened first and each `.csv` or `.txt` file in it
  is matched to its own definition; other files are ignored. A zip that unpacks
  to more than 32 MiB is refused. Workbooks, PDFs and protected files are not
  recognised.
- A fee that has its own row is its own transaction.
- `otherAmount` is counted in the decimal places of the currency in
  `otherCurrency`. Both are left out when either cell is blank.

A format these settings cannot express needs a new generic helper, described by
what it does to a file.
