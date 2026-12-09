# finance: a self-hosted money dashboard you build up by feeding it documents

A small personal finance app for one person on their own server. Hand it a bank
statement, a loan statement, a pay stub, a bill or a tax form, and an agent
(Claude Code, in practice) reads it, files it in the document catalog, and
updates the numbers it touches. The dashboard redraws as each change lands.
You can also click any figure and edit it yourself.

It replaces a budgeting spreadsheet. You import the sheet once, then this
database is the record.

## What you can feed it

| Send it | It files the document and updates |
|---|---|
| Bank or brokerage statement (checking, savings, HYSA, brokerage, 401k, HSA) | that account's balance on the statement date |
| Credit card statement | the card balance, plus any new recurring merchants it spots in the transactions |
| Loan statement (student loans, auto, mortgage) | each loan's balance and rate on that date, which feeds the debt payoff chart |
| Pay stub or offer letter | take-home income (weekly, monthly or yearly) |
| Bill, receipt, renewal or "your subscription" email | recurring payments: amount, how often, due day |
| Insurance declaration or policy letter | the premium as a recurring payment; cash value, if any, as an account |
| Tax form (W-2, 1099, 1098-E, 1095-C, 1099-SA…) | the catalog, with the key amounts recorded |
| Screenshot of a balance, or a CSV export | whatever balances or transactions it shows |
| A spreadsheet you already keep | everything, through one bulk `POST /api/import` |

Every document gets a catalog row recording what it changed, and the file itself
is stored and backed up. Every change goes in an activity log.

## The bank feed

Statements are optional once the bank feed is on. It connects through
[Plaid](https://plaid.com/) (read-only; Plaid's free Trial plan covers 10 bank
connections, and removing one doesn't give it back): you sign up for a Plaid
developer account, paste its client ID and Production secret on Accounts →
Linked banks, add each bank through Plaid Link (bank or card, student loan, or
retirement/investment account, or balance only for one
Plaid lists under nothing else, like HealthEquity), and match each feed account to one of yours.
Once a day the app logs each matched account's balance (one point per month,
the latest wins, and a balance typed or filed from a statement that day wins
over the feed's) and pulls new transactions for cash and card accounts, and
every contribution, match, dividend and fund move for retirement and investment
accounts (the first sync reaches back two years, Plaid's limit). Banks
and cards ask Plaid for 24 months of history; matching an account later re-reads
its bank's history so its past transactions come in. The keys and each bank's
access token are credentials: they live in `DATA_DIR/plaid.json` (mode 600) and
never reach the PWA, the connector or the backups. Problems (a bank that needs
you to sign in again, which the card fixes through Link, Plaid errors, unmatched
accounts) show up in the overview's "needs updating" list. For a card the feed
can't reach, its statement's transactions can be added by hand or by an agent
(`POST /api/transactions`); when the feed later covers it, feed rows take those
over instead of duplicating them.

## What it shows

- **Overview:** a greeting, net worth and its change, debt left, take-home, fixed bills and
  what's left after them. A take-home split bar, debt payoff progress per lender,
  charts for net worth and card balances,
  plus a "needs updating" list (accounts not logged recently, bills missing an
  amount or due date) and what's due in the next two weeks.
- **Accounts:** every account by type with its latest balance, the bank feed
  (connect, match accounts, sync now, disconnect), a form to log a
  set of month-end balances. Click any account row for its page: a history
  chart and table, its latest breakdown (e.g. Roth vs pre-tax) when a statement
  gives one, recent transactions for cash and card accounts, and for a
  retirement account fed by Plaid, contributions by month and year (yours vs
  your employer's match and contribution), this year's growth beyond what went
  in, and each paycheck, dividend and move between funds.
- **Spending**, four pages:
  - **Overview:** earned vs spent by month (what was left, or how far short),
    then spending by month across every account; click a month to
    see underneath it a donut of every category and that month's transactions
    (categories fixable in place); click a category to list only its
    transactions, such as what's still uncategorized.
  - **Budget:** take-home split into bills, everyday targets, yearly pots and
    what's left to save; this month's spending against each monthly target and
    this year's against each pot, with a mark for an even pace (targets
    editable in place). The home page shows the month so far and the same split.
  - **Recurring:** income and recurring payments, all editable in place, with
    any payment missing an amount or due date highlighted, the last real charge
    found for each (one click to take its amount), paychecks the feed has seen,
    charges that repeat but aren't tracked yet, and a "Rent & utilities" grid
    that fills itself from card and bank charges; months paid by Venmo are
    reported by hand, with the receipt.
  - **Transactions:** every transaction, filtered by text, categories,
    accounts (pick several of each) and period; fix one category from its tag (search, or type a new name to
    make your own category, like a trip), or tick several and sort them
    together.
  - **Rules:** text that sorts matching transactions into a category, past
    and future; add or remove them.
- **Debt:** each loan's balance, rate and status, the payoff chart, and the
  interest accruing each month.
- **Documents:** a grid of which statements are on file for each account, month
  by month; a zip export of every statement since a date; and the catalog, with
  drag-and-drop upload (several files at once).
  Anything not yet applied shows "Not filed yet" until the agent reads it.
- **Backlog:** ideas for making the dashboard better, added on the page or by
  Claude through the connector; tick them off as they ship.
- **Log:** every change, the nightly backups and a "back up now" button, and
  the Claude access keys (create, see when each was last used, revoke).

Net worth is fresh asset balances minus fresh card balances. A balance older
than `STALE_DAYS` (92 by default) stops counting and shows up as a gap, rather
than quietly carrying an old number forward. The chart only plots dates where
every account has a fresh balance, except that a small account added later
(under 2% of assets) doesn't erase the dates before it was tracked. Loans are tracked separately as
debt.

## How it's built

- **Backend** (`backend/`): Node + TypeScript + Express, with SQLite through
  `better-sqlite3`. It serves JSON at `/api/*` and the built PWA at `/`. Every
  write appends to the activity log and emits a `changed` event on
  `/api/events` (SSE), which open pages listen to.
- **PWA** (`web/`): vanilla TypeScript + Vite, built on
  [`@brainbot/web-toolkit`](https://github.com/slaguardia/brainbot/tree/master/web-toolkit)
  (design tokens, app shell, service worker). The charts are hand-rolled SVG,
  with no chart or UI framework.
- **Storage:** `/data/finance.db` and `/data/files/<sha256><ext>`. Stored files
  are content-addressed, so the same document uploaded twice is stored once.
- **Backups:** each night (after `BACKUP_HOUR`) it writes a consistent snapshot
  to `BACKUP_DIR/finance-YYYY-MM-DD.db` using SQLite's online backup API, copies
  stored files to `BACKUP_DIR/files/`, and keeps the newest `BACKUP_KEEP` (30)
  snapshots.
- **Auth:** none in the app, by design. It's meant to sit behind an auth edge
  (here, Caddy `forward_auth` to oauth2-proxy with Google sign-in and an email
  allowlist). `/api/me` echoes the edge's `X-Auth-Request-Email`.
  **Don't expose it to the internet without that.**

## Data model

| Table | Holds |
|---|---|
| `accounts` | id (slug), name, kind (`cash` `investment` `retirement` `insurance` `card` `loan`), institution, last 4, closed |
| `balances` | account, as-of date, balance, rate (APR %), source document, `source` (`feed` when the bank feed logged it) |
| `period_notes` | a note for a date ("holiday travel"), shown with that date's balances |
| `recurring` | name, how often (`weekly`, `biweekly`, `monthly`, `quarterly`, `semiannually`, `annually`), amount, due day (+ a month it falls in, for quarterly and longer) or a start date (weekly / every two weeks), category, active |
| `income` | label, amount, per `week`/`month`/`year` |
| `breakdowns` | how an account's balance splits on a date, in named groups (a 401(k) by Roth / pre-tax, by who put it in, by fund) |
| `documents` | dates, type, issuer, description, amount, what it was applied to, notes, stored file or external link |
| `feed_accounts` | each account the bank feed reports, which of ours it is (or ignored), its last balance and any error |
| `transactions` | account, posted date, amount (money out negative), description, payee, memo, merchant code, category and how it was set, notes, feed ids or source document |
| `investment_activity` | retirement/brokerage activity from the feed: date, type (buy, cash, fee, transfer), the provider's wording, fund, amount |
| `category_rules` | text to match → category |
| `targets` | category → amount, a month (everyday cap) or a year (pot) |
| `activity` | timestamped one-line summary of every change |

## API

Everything the UI does goes through these, so an agent can do the same.

```
GET    /api/overview                     tiles, series, gaps, due soon, recent activity
GET    /api/accounts | /api/accounts/:id
POST   /api/accounts                     {id, name, kind, institution?, last4?}
PATCH  /api/accounts/:id
PUT    /api/balances                     {account_id, as_of, balance, rate?, document_id?}  or  {balances: [...]}
DELETE /api/balances/:account/:as_of
PUT    /api/breakdowns                   {account_id, as_of, document_id?, rows: [{group, label, amount, detail?}]}  replaces that date's split
DELETE /api/breakdowns/:account/:as_of
GET    /api/balances?kind=card           every balance joined with its account
PUT    /api/notes/:as_of                 {note}  ("" removes it)
GET    /api/recurring | POST | PATCH /:id | DELETE /:id
POST   /api/recurring/:id/report         {doc_date, amount}  one month's bill (rent, utilities): catalogued, becomes the amount
GET    /api/income    | POST | PATCH /:id | DELETE /:id
GET    /api/documents | POST {…metadata} | PATCH /:id | DELETE /:id
PUT    /api/documents/:id/file           raw body, Content-Type + X-Filename headers
GET    /api/documents/:id/file
GET    /api/documents/export?since=YYYY-MM-DD   every stored statement since that date, as a zip
POST   /api/import                       {accounts, balances, notes, recurring, income, documents, source?}
GET    /api/feed                         bank feed status, linked banks and their accounts (never keys or tokens)
PUT    /api/feed/keys                    {client_id, secret}  check and save the Plaid keys
POST   /api/feed/link-token              {kind: bank|loan|investment|balance, item_id?}  a Plaid Link token (item_id = sign in again)
POST   /api/feed/banks                   {public_token, institution, kind}  link a bank Link returned, then sync
DELETE /api/feed/banks/:item_id          unlink one bank at Plaid (ends its billing)
POST   /api/feed/sync                    pull now (at most once a minute; it also runs daily after FEED_HOUR)
PATCH  /api/feed/accounts/:feed_id       {account_id?, ignored?}  which of ours a feed account is
DELETE /api/feed                         unlink every bank and forget the keys
GET    /api/transactions?from&to&account_id&category&uncategorized=1&q&limit
POST   /api/transactions                 {account_id, document_id?, transactions: [{posted, amount, description, payee?}]}  from a statement; duplicates skipped
PATCH  /api/transactions/:id             {category?, notes?}  (category null = back to automatic)
POST   /api/transactions/categorize      {ids, category}
GET    /api/spending?months=6            by month and category, this month vs usual, top merchants, repeating charges
GET    /api/plan                         earned vs spent by month, the take-home split, spending against each target
PUT    /api/targets                      {category, amount, period: month|year}  set (or replace) a target
DELETE /api/targets/:category
GET    /api/rules     | POST {pattern, category} | DELETE /:id
GET    /api/backups | POST /api/backups
GET    /api/backlog   | POST {title, details?} | PATCH /:id {title?, details?, status?} | DELETE /:id
GET    /api/keys      | POST {label} → {key} (shown once) | DELETE /:id
GET    /api/activity | /api/events (SSE) | /api/me | /healthz
```

## Talking to it from a Claude chat

`/mcp` is an [MCP](https://modelcontextprotocol.io) server, so a Claude chat can
read the record and make small edits. Create a key on the Log page, then either
add `https://<host>/mcp/<key>` as a custom connector in claude.ai, or run
`claude mcp add --transport http finance https://<host>/mcp --header "Authorization: Bearer <key>"`
for Claude Code.

Tools: `get_overview`, `list_accounts`, `get_account_history`, `get_budget`,
`get_trends`, `get_recent_changes` to read; `log_balance`, `add_bill`,
`update_bill`, `report_bill_payment`, `add_income`, `update_income`,
`add_account`, `set_balance_breakdown` to edit; `get_spending`,
`list_transactions`, `categorize_transactions`, `list_category_rules`,
`add_category_rule`, `add_statement_transactions` for spending; `list_documents`,
`catalog_document`, `mark_document_filed` to file a document the chat was shown
(upload the original on the Documents page; the chat fills in that entry);
`list_backlog`, `add_backlog_item` for the backlog. Nothing deletes, stored
files never leave through it, only entries not yet filed can be changed, and
every edit lands in the Log marked "(via Claude)".

The edge has to let `/mcp` through without its own login (claude.ai calls it
from Anthropic's servers), so the key is the only lock there. Only a SHA-256 of
each key is stored (`DATA_DIR/access-keys.json`); revoking one cuts it off on
the next request.

`scripts/fin` calls the API from the host over the Docker network:

```bash
scripts/fin GET /api/overview
scripts/fin PUT /api/balances '{"account_id":"checking","as_of":"2026-10-31","balance":4210.55}'
scripts/fin POST /api/documents '{"type":"Statement","issuer":"Example Bank","doc_date":"2026-10-31"}'
scripts/fin upload 12 ~/statement.pdf
```

## Running it

```bash
# backend (dev): data/ and backups/ land next to it
cd backend && npm install && npm run dev            # :8789

# PWA: built into web/dist (committed; the image bakes it in)
scripts/build-web.sh                                # needs Docker; expects ../brainbot next to this repo

# image
docker build -f backend/Dockerfile -t finance .
docker run -v finance-data:/data -v "$PWD/backups:/backups" -e TZ=America/New_York finance
```

Environment variables: `PORT` (8789), `DATA_DIR`, `BACKUP_DIR`, `BACKUP_HOUR`
(4), `BACKUP_KEEP` (30), `STALE_DAYS` (92), `TZ` (used for "today" and backup
times).

Your data never goes in the repo. `data/`, `backups/`, `*.db` and `seed*.json`
are all gitignored.

## Working on it with Claude Code

[`CLAUDE.md`](CLAUDE.md) tells an agent how to file a document, how to change
the dashboard, and how to ship a change. The idea is that you keep telling it
what you want to see, and it keeps building.

## License

MIT
