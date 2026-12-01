# 1. Running it locally

## 1.1 Quickest — the self-contained demo file

```bash
cd frontend
npm install
npm run build:single
# open frontend/dist-single/cleanshift-demo.html with a local web server
npx vite preview --outDir dist-single
```

One HTML file, no backend, no database. All the code is inlined into the page,
so you can also simply double-click `frontend/dist-single/cleanshift-demo.html`
to open it straight from disk. Changes are kept in your browser's storage;
**Reset demo data** in the top bar puts everything back.

## 1.2 The full stack (React + PHP + MySQL)

**Prerequisites:** PHP 8.1+ with `pdo_mysql`, MySQL 8 / MariaDB 10.4+, Node 18+.

```bash
# 1. configure (the defaults already match a stock XAMPP install)
# cp: Copy-Item
cp .env.example .env

# 2. start MySQL, then create the database, schema and demo data
# php: C:\XAMPP\PHP\PHP.exe
php database/setup.php

# 3. start the API
# php: C:\XAMPP\PHP\PHP.exe
php -S 127.0.0.1:8080 -t backend/public backend/public/router.php

# 4. in a second terminal, start the front end
cd frontend
npm install
npm run dev          # http://localhost:5173
```

Open <http://localhost:5173> and sign in with the accounts in §2. The Vite dev
server proxies `/api` to port 8080, so the browser sees a single origin.

Useful extras:

```bash
php database/setup.php --seed    # re-seed only, keeps the schema
php database/setup.php --check   # connection + row counts
curl http://127.0.0.1:8080/api/health
```

**Deploying under Apache instead:** point a VirtualHost or Alias at
`backend/public/` — the `.htaccess` there handles the front-controller rewrite —
then `cd frontend && npm run build` and serve `frontend/dist` from the same
origin, or set `CORS_ORIGINS` in `.env` to the front end's origin.

---

# 2. Try it

## Demo accounts

These work in both the demo file (§1.1) and the full stack (§1.2).

| Account | Role | Password |
|---|---|---|
| `hanna@cleanshift.example` | supervisor (planner) | `demo1234` |
| `ritva@cleanshift.example` | cleaner | `demo1234` |
| `oskar@cleanshift.example` | cleaner (15 h/week trainee) | `demo1234` |

The sign-in screen has one-click buttons for all three — no typing needed.

## Run the real stack locally

Needs PHP 8.1+ and MySQL 8 / MariaDB 10.4+ (XAMPP is enough), plus Node 18+ for
the front end. Step-by-step instructions are in §1.2.

---