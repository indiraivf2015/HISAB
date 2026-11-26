# Hisaab

A private expense-splitting app for a closed group of people. Record who paid for what, split it
equally, by exact amounts, by percentages or by shares, see who owes whom, and record payments
when people settle up.

There's no public sign-up. An admin creates every account.

Stack: NestJS 11 rendering Handlebars views, PostgreSQL through Drizzle ORM, sessions stored in
Postgres. No frontend build step and no containers: Node and a local Postgres are all it needs.

---

## 1. Install PostgreSQL

Any version from 13 up works (the schema uses `gen_random_uuid()`, built in since 13).

**Windows.** Download the installer from <https://www.postgresql.org/download/windows/> and run
it. Keep the default port (5432) unless something else uses it, and remember the password you set
for the `postgres` user. Afterwards `psql` lives in `C:\Program Files\PostgreSQL\<version>\bin`;
add that folder to your `PATH` or call it with the full path.

**macOS.** With Homebrew:

```sh
brew install postgresql@17
brew services start postgresql@17
```

**Ubuntu / Debian.**

```sh
sudo apt update
sudo apt install postgresql
sudo systemctl enable --now postgresql
```

## 2. Create the database and a role for the app

Open `psql` as the superuser:

- Windows: `psql -U postgres`
- macOS (Homebrew): `psql postgres`
- Ubuntu: `sudo -u postgres psql`

Then:

```sql
CREATE ROLE hisaab WITH LOGIN PASSWORD 'pick-a-strong-password';
CREATE DATABASE hisaab OWNER hisaab;
\q
```

## 3. Configure

```sh
cp .env.example .env
```

Edit `.env`:

| Variable           | What it's for |
|--------------------|---------------|
| `DATABASE_URL`     | `postgres://hisaab:<password>@localhost:<port>/hisaab`. Change the port if your Postgres isn't on 5432. |
| `SESSION_SECRET`   | Long random string, at least 16 characters. Changing it logs everyone out. |
| `PORT`             | Port the app listens on. Default 3000. |
| `NODE_ENV`         | `development` locally, `production` on a server (turns on secure cookies, HSTS, view caching). |
| `ADMIN_NAME`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` | The first admin, created by `npm run db:seed`. |
| `LOGIN_RATE_LIMIT` | Login attempts allowed per minute per IP + email pair. Default 5. |

To generate a session secret:

```sh
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

## 4. Run it

Requires Node.js 20 or newer.

```sh
npm install
npm run db:migrate   # creates the tables
npm run db:seed      # creates the first admin (safe to run again)
npm run dev          # http://localhost:3000
```

Log in with `ADMIN_EMAIL` / `ADMIN_PASSWORD`. You'll be asked to choose a new password straight
away; the one in `.env` is only for the first login.

Then go to **Admin → Add a person** for each member. Each person gets a temporary password, which
they have to change the first time they log in.

## 5. Running in production

```sh
npm ci
npm run build
npm run db:migrate
npm run db:seed
```

Set `NODE_ENV=production` in `.env`. Session cookies are then marked `Secure`, so **serve the app
over HTTPS**, normally behind nginx or Caddy as a reverse proxy. The app trusts one proxy hop for
the client IP (used by the login rate limit).

### With pm2

```sh
npm install -g pm2
pm2 start dist/main.js --name hisaab
pm2 save
pm2 startup            # prints a command that makes pm2 start on boot
```

pm2 runs from the project directory, so the app finds `.env`, `views/` and `public/` on its own.
After pulling new code: `npm ci && npm run build && npm run db:migrate && pm2 restart hisaab`.

### With systemd (Linux)

`/etc/systemd/system/hisaab.service`:

```ini
[Unit]
Description=Hisaab
After=network.target postgresql.service

[Service]
Type=simple
User=hisaab
WorkingDirectory=/opt/hisaab
ExecStart=/usr/bin/node dist/main.js
Restart=on-failure
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
```

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now hisaab
journalctl -u hisaab -f      # logs
```

A minimal nginx site in front of it:

```nginx
server {
    server_name hisaab.example.com;
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
    # add TLS, e.g. with certbot --nginx
}
```

### Backups

Everything, sessions included, is in the one database:

```sh
pg_dump -U hisaab -Fc hisaab > hisaab-$(date +%F).dump
```

---

## Tests

```sh
npm test             # ledger unit tests, no database needed
npm run test:e2e     # full HTTP tests against a real database
```

The e2e suite needs `TEST_DATABASE_URL` pointing at a **separate** database. It runs the
migrations itself and **deletes everything in that database** before starting.

```sql
CREATE DATABASE hisaab_test OWNER hisaab;
```

```sh
# macOS / Linux
TEST_DATABASE_URL=postgres://hisaab:<password>@localhost:5432/hisaab_test npm run test:e2e
# Windows PowerShell
$env:TEST_DATABASE_URL="postgres://hisaab:<password>@localhost:5432/hisaab_test"; npm run test:e2e
```

Other checks: `npm run lint`, `npm run typecheck`.

---

## How the money works

- Amounts are stored as **integer paise** in `bigint` columns. Input like `1,250.5` is parsed by
  splitting on the decimal point, never through a float. Display formatting builds `₹1,250.50`
  from the integer rupees and paise separately. The cap is ₹100 crore per expense.
- Every expense has one row per person in `expense_splits` with `paid_minor` and `owed_minor`.
  For each expense, total paid = total owed = the amount. The service checks this before writing,
  and checks it again with a SQL `SUM` inside the same transaction before committing.
- **Equal** splits give the leftover paise, one at a time, to people in user-id order:
  ₹100 between three is ₹33.34 / ₹33.33 / ₹33.33. **Percent** and **shares** use the
  largest-remainder method, so the paise always add up exactly.
- A **payment** (settle up) is an expense of type `payment`: the payer "paid" the amount and the
  receiver "owes" it, which moves both balances towards zero.
- A person's **net** in a group is Σ paid − Σ owed over non-deleted rows. Nets always sum to zero,
  and the code asserts that every time it computes them.
- **Simplify debts** (on by default) matches the biggest debtor with the biggest creditor until
  everyone is settled. That takes at most n − 1 payments for n people. With it off, debts are kept
  per expense (people owe whoever paid that expense), and opposite directions between the same
  two people cancel out.
- The dashboard's per-person figures add up each group's debts as that group displays them, so the
  dashboard and the group pages always agree.

The pure logic is in `src/ledger/` and has its own tests.

## Share links

Every group has a link like `https://your-host/join/<token>`, shown on the group page with a
**Copy link** button. Whoever opens it is sent to log in first. Only accounts an admin created
can log in, so the link never creates accounts. After logging in (and choosing a password, if
it's their first time) they see the group and join with one click. Any member can press
**Reset link**, which makes a new link and stops the old one working.

## Connecting through a tunnel (e.g. to RDS)

Instead of `DATABASE_URL` you can set `PG_HOST`, `PG_PORT`, `PG_DATABASE`, `PG_USER`,
`PG_PASSWORD`. When `PG_HOST` is set these win, and the connection is encrypted without checking
the certificate (`PG_SSL=no-verify`, right for a tunnel to `localhost`). Set `PG_SSL=require` when
connecting straight to the database host, or `PG_SSL=disable` for a local Postgres without TLS.

## Decisions worth knowing

- **CSRF** uses a synchronizer token kept in the session. Every form posts it as `_csrf`.
- **Deactivating** a user or **resetting** their password deletes their live sessions straight
  away, rather than waiting for the cookie to expire.
- **Removing a member** is only allowed when their balance in that group is exactly zero. The check
  and the removal run in one transaction that locks the group row, and expense writes take a shared
  lock on the same row, so nothing can slip in between.
- **Payments can't be edited**, only deleted (and restored). To correct one, delete it and record
  it again.
- **Admins can't open groups they aren't in.** The admin "Groups" page is an overview: name,
  creator, member count and total spent.
- Groups, expenses, comments, settlements and the dashboard each have their own folder, but they
  are registered in one Nest module (`GroupsModule`). They share the membership guard and the
  balance service, and separate modules would only have added circular imports.
- `GET /groups` (a list of your groups) exists in addition to the routes in the original spec,
  because the top navigation links to it.

## Room for later

The schema leaves space for these without restructuring:

- **1:1 expenses with a friend**: a hidden two-person group (a boolean on `groups`).
- **Multi-currency**: `expenses.currency` and `groups.default_currency` already exist; conversion
  would add a rate column.
- **Receipts, recurring expenses, reminders, charts**: new tables keyed on `expense_id` / `group_id`.

## Project layout

```
src/
  main.ts, app.setup.ts     bootstrap; middleware order (helmet → static → body → session → csrf)
  config/                   env validation
  db/                       schema.ts, db.module.ts, seed.ts
  auth/                     login, logout, password change, guards
  users/                    admin: people, groups overview, system activity
  groups/                   groups, membership, balances, view presenters
  expenses/                 expense form parsing, CRUD, CSV export
  settlements/              settle up
  comments/
  activity/                 activity log and the sentences it renders as
  dashboard/
  ledger/                   pure money logic + unit tests
  common/                   CSRF, flash, Handlebars helpers, error filter
views/                      layouts/main.hbs, partials/, one folder per area
public/css/style.css        the only stylesheet (system fonts, light + dark)
public/js/app.js            the only script: live split calculator on the expense form
drizzle/                    generated SQL migrations
test/                       e2e tests
```
