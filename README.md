# CleanShift — shift planning for a cleaning company

A working mini-demo of the one thing that actually goes wrong in a cleaning
company's day: **somebody calls in sick at 06:30 and four customer sites are
suddenly about to be missed.**

React + TypeScript front end, PHP 8 REST API, MySQL/MariaDB database.
All data is fictitious; nothing connects to a real system.

---

## 1. Try it

### Hosted demo (nothing to install)

**https://claude.ai/artifact/7S2VzGX38sAFfZ64N3AMRp**

| Account | Role | Password |
|---|---|---|
| `hanna@cleanshift.example` | supervisor (planner) | `demo1234` |
| `ritva@cleanshift.example` | cleaner | `demo1234` |
| `oskar@cleanshift.example` | cleaner (15 h/week trainee) | `demo1234` |

The sign-in screen has one-click buttons for all three — no typing needed.

> The hosted build runs the **same UI** against an in-browser copy of the API,
> so it needs no server. The rules, error codes and demo data are identical to
> the PHP backend (see [§6 Known limitations](#6-known-limitations-and-unfinished-business)).
> Your changes are saved in your own browser only; **Reset demo data** in the
> top bar puts everything back.

### Run the real stack locally

See [§4 Running it locally](#4-running-it-locally). Needs PHP 8.1+ and
MySQL 8 / MariaDB 10.4+ (XAMPP is enough), plus Node 18+ for the front end.

---

## 2. The problem I chose

I scoped down to the part of cleaning operations where software earns its keep.

A supervisor plans ~50 recurring visits a week across 10 customer sites with 13
cleaners. The weekly plan is the easy part — it barely changes. What costs real
money is **the morning disruption**:

- A cleaner reports sick. Which visits are now at risk? Nobody knows without
  reading the whole spreadsheet.
- Who can cover? Not just "who is free" — the medical centre needs clinical
  waste training, the office tower needs the alarm code, and a part-timer on a
  15 h contract cannot take a fifth shift without going over.
- The planner is under time pressure, so they phone whoever picks up. That is
  how a cleaner ends up double-booked, or sent to a site they are not trained
  for, with no record of who decided it.

So the product question is not "can we draw a calendar". It is: **when the plan
breaks, how fast can the supervisor get from "Ritva is sick" to a safe,
recorded decision?**

CleanShift answers that in one action and one screen.

---

## 3. What is implemented

### 3.1 The main workflow — absence → impact → re-staffing

`POST /api/absences` does all of this atomically, and the UI shows the result
as an **impact report**:

1. Validates the absence window and rejects an overlap with one already filed.
2. Finds every visit the absence collides with.
3. **Releases** the ones that can still be re-staffed (unassigned, flagged for
   the planner, version bumped) and **leaves alone** the ones it must not touch
   — already completed, already in the past — listing each with its reason.
4. Runs the ranking engine per released visit and returns the best substitutes
   with their reasoning.
5. Writes the audit trail and queues notifications to a simulated outbox.

The response tells the supervisor what broke, how many hours are at risk, which
visits nobody can cover, and who to call first. From there, **Staff this visit**
opens the shift panel with the candidate list already ranked.

### 3.2 The ranking engine

Every "can X take this shift?" question runs through one rules engine, and each
finding carries a severity:

| Severity | Meaning | Examples |
|---|---|---|
| **hard** | impossible — no override exists | `ON_ABSENCE`, `DOUBLE_BOOKED`, `USER_INACTIVE` |
| **soft** | allowed only if the supervisor explicitly accepts it | `SKILL_MISMATCH`, `MAX_HOURS_EXCEEDED` |
| **info** | worth knowing, never blocks | `TIGHT_TRAVEL`, `BUSY_DAY` |

Candidates come back in three buckets — **available**, **needs override**,
**blocked** — and the blocked ones are shown too, with the reason, because
"why can't I pick Mira?" is the question a planner actually asks.

Ranking is deliberately simple and explainable (site familiarity, hours
headroom, travel gap, day load). Every point of the score is returned as text,
so the planner can disagree with it.

### 3.3 Exception handling

This is the part I spent the most time on. The server **re-checks every rule on
write**, never trusting the browser's copy, and a refusal is never a dead end —
each one carries a machine-readable code plus whatever the UI needs to recover.

| Situation | Response | What the UI does |
|---|---|---|
| Substitute already booked in that window | `409 DOUBLE_BOOKED` | shown greyed-out with the clashing site and time |
| Substitute is on their own absence | `409 ON_ABSENCE` | same |
| Substitute lacks the site's required training | `422 OVERRIDE_REQUIRED` + `requires: [override_skill]` | dialog naming the rule; **Assign anyway** stays disabled until it is ticked |
| Substitute would pass their contract hours | `422 OVERRIDE_REQUIRED` + `requires: [override_hours]` | same |
| Two planners edit the same shift | `409 VERSION_CONFLICT` + the current shift | panel refreshes and explains what changed |
| Cleaner already checked in, planner reassigns | `409 SHIFT_IN_PROGRESS` + `confirm_with: force` | "this will discard their check-in" confirmation |
| Shift completed / cancelled / missed | `409 SHIFT_NOT_EDITABLE` | actions hidden, reason shown |
| Check-in more than 30 min early | `409 TOO_EARLY` + earliest allowed time | told when they can check in |
| Check-out with an unfinished checklist | `422 TASKS_INCOMPLETE` + the open items | lists them, offers "check out with a note" → completed **but flagged** |
| Second visit booked over an existing one at a site | `409 SITE_DOUBLE_BOOKED` | inline error on the create dialog |
| Same sick leave filed twice | `409 ABSENCE_OVERLAP` | shows the existing record |
| Absence ends before it starts / is 100 days long | `422 VALIDATION_FAILED` | per-field errors on the form |
| Cleaner tries to plan, or touch another cleaner's shift | `403 FORBIDDEN` | those controls are not rendered either |
| Expired or forged token | `401` | returns to sign-in |
| Unknown route / wrong verb / malformed JSON | `404` / `405` + `Allow` / `400` | toast with the server's message |
| Database down | `503 DATABASE_UNAVAILABLE` | tells you to start MySQL and run setup |

Two more worth calling out:

- **Soft rules are overridable, but the override is recorded.** The shift keeps
  `skill_override` / `hours_override`, the audit entry names the rule, and the
  week board badges it. Breaking a rule is allowed; hiding it is not.
- **Cancelling an absence does not silently restore the original cleaner.** By
  then a substitute is usually booked. The API returns which visits are still
  unstaffed and lets the planner decide.

### 3.4 Second workflow — the cleaner's day

`My day` is the phone-side view: today's visits in order, check in on arrival
(lateness is detected and reported to the planning desk), tick off the site
checklist, check out. A job finished with open tasks is completed **and flagged**
with the cleaner's explanation, which is what the planner needs to follow up
with the customer.

### 3.5 Supporting features

- Week board with coverage %, open visits, flagged visits, planned hours, overdue.
- Hours-per-cleaner table against contract limits, with over-limit highlighting.
- Create / move / cancel a visit (cancelling requires a reason, which goes to
  the customer in the outbox).
- Audit trail and simulated outbox on one page.
- Idempotent housekeeping sweep: a visit past its end time that nobody started
  is recorded as `missed` rather than sitting there looking staffed.
- Role separation: a cleaner only ever receives their own shifts from the API.
- Light/dark theme, keyboard-navigable dialogs, responsive to phone width.

---

## 4. Running it locally

### 4.1 Quickest — the self-contained demo file

```bash
cd frontend
npm install
npm run build:single
# open frontend/dist-single/cleanshift-demo.html with a local web server
npx vite preview --outDir dist-single
```

One HTML file, no backend, no database. (Opening it via `file://` will not work
— browsers block ES modules from the filesystem.)

### 4.2 The full stack (React + PHP + MySQL)

**Prerequisites:** PHP 8.1+ with `pdo_mysql`, MySQL 8 / MariaDB 10.4+, Node 18+.

```bash
# 1. configure (the defaults already match a stock XAMPP install)
cp .env.example .env

# 2. start MySQL, then create the database, schema and demo data
php database/setup.php

# 3. start the API
php -S 127.0.0.1:8080 -t backend/public backend/public/router.php

# 4. in a second terminal, start the front end
cd frontend
npm install
npm run dev          # http://localhost:5173
```

Open <http://localhost:5173> and sign in with the accounts in §1. The Vite dev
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

### 4.3 Configuration

All of `.env` is optional; the defaults target a stock XAMPP/MAMP install.

| Variable | Default | Purpose |
|---|---|---|
| `DB_HOST` / `DB_PORT` / `DB_NAME` / `DB_USER` / `DB_PASS` | `127.0.0.1` / `3306` / `cleaning_shift_demo` / `root` / *(empty)* | database connection |
| `APP_SECRET` | random per boot | signs API tokens |
| `APP_TOKEN_TTL` | `43200` | token lifetime in seconds |
| `APP_DEBUG` | `false` | include exception detail in 500 responses |
| `CORS_ORIGINS` | `*` | comma-separated allowed origins |
| `DEMO_ALLOW_RESET` | `true` | lets a supervisor rebuild the demo data |

---

## 5. Testing

Two suites, both runnable from a clean checkout, **230 assertions total**.

### Backend — end-to-end over HTTP (139 assertions)

```bash
# with the API running and the data seeded
php backend/tests/api_test.php
```

Black-box: every assertion goes over HTTP, so what is tested is exactly what the
browser gets — status code, error code and payload shape. It re-seeds at the
start *and* the end, so it is safe to run repeatedly and leaves the demo clean.

It covers the happy path plus every row of the exception table in §3.3:
authentication and role separation, the full absence workflow and its impact
report, hard blocks, override-required and override-accepted assignment, a real
reassignment, optimistic-locking conflicts, check-in/check-out edge cases,
routing and payload errors, and the coverage KPIs.

### Front end — the in-browser backend (91 assertions)

```bash
cd frontend
npm test          # bundles the TS suite with esbuild and runs it on Node
npm run typecheck # tsc --noEmit, strict mode, zero errors
```

The hosted demo runs on the in-browser API rather than PHP, so it needs its own
proof. This suite mirrors the PHP one assertion for assertion on the same
scenario, which is what keeps the two implementations honest with each other.

### Browser verification

The built demo was driven end to end in headless Chrome over the DevTools
protocol — sign in, open a shift, report the sick leave, read the impact report,
hit the override dialog, confirm it stays disabled until the rule is accepted,
assign, and check the audit trail — with **zero console errors**.

### The scenario the data is built around

The seed data is engineered, not random, so the interesting paths are
reproducible on **any day you run it**:

- **Riverside Medical Centre** requires *both* hygiene passport and clinical
  waste training. On the showcase day (tomorrow, or Monday if that is a
  weekend) the only three people holding both are Ritva (assigned there), Satu
  (booked 08–12 elsewhere) and Leila (booked 07–11 elsewhere).
  → Reporting **Ritva Salo** sick for tomorrow produces a visit with **no
  fully-qualified substitute** — the override path.
- Her other visit that day, **Granite Tower Offices**, has several clean
  candidates — the happy path. Both appear in the same impact report.
- **Oskar Lind** is a 15 h/week trainee already booked for 13 h, so almost any
  extra shift trips `MAX_HOURS_EXCEEDED`.
- Last week contains a **missed** visit and one **completed with an open task**,
  so the board opens with history worth looking at.

**Two-minute walkthrough:** sign in as Hanna → *Absences* → select *Ritva Salo*,
*Tomorrow* → **Report absence and re-staff** → read the impact report → on the
medical centre row press **Staff this visit** → pick anyone → the override
dialog appears → tick the rule → assign → *Activity* shows the whole chain.

---

## 6. Known limitations and unfinished business

Being straight about what I did not do:

1. **The rules engine exists twice.** `backend/src/Service/ConflictChecker.php`
   and `frontend/src/api/mock/rules.ts` are hand-kept ports of each other. That
   is the price of a hosted demo that needs no server, and it is the first thing
   I would delete in a real build — the mock would go, and the demo would run
   against a deployed API. The mirrored test suites are the guardrail in the
   meantime.
2. **Auth is demo-grade.** Passwords are properly hashed (`password_hash`) and
   tokens are HMAC-signed and expiring, but there is no refresh, no revocation
   list, no rate limiting beyond a fixed delay on a failed login, and no CSRF
   story because the API is token-based and stateless. Fine for a demo, not for
   production.
3. **No recurring-visit model.** The seeder generates from weekly contracts, but
   the app itself only knows about individual visits. A real system needs a
   recurrence rule, plus "edit this one / edit the series".
4. **Travel time is a proxy, not a map.** Sites have a `travel_zone` string and
   the buffer is 20 min within a zone, 45 min across. Real routing would use
   actual distances; the rule structure would not change.
5. **Notifications are simulated by design.** Messages are written to the
   `notifications` table and shown in the Outbox. Wiring a real SMS gateway is a
   deliberate omission — the brief says no connections to real systems.
6. **No real-time updates.** The version check catches concurrent edits and
   tells you to reload, but there is no WebSocket push, so two planners still
   discover a conflict on write rather than live.
7. **The sweep runs on read.** Marking overdue visits as `missed` happens inside
   the shift-list request. It is idempotent and cheap at this scale, but it
   belongs in a cron job.
8. **Not tested:** cross-browser beyond Chromium, screen readers (the markup is
   labelled and keyboard-navigable, but unverified), and load beyond demo size.
9. **No front-end component tests.** The suites cover both API implementations
   and the browser run was scripted end to end, but there are no React unit
   tests. For a demo I judged API-level coverage the better use of the time.

### Scope and time

Scoped at roughly **one focused working day**. The budget went deliberately into
depth over breadth: one workflow that genuinely works end to end, with the
failure cases handled properly, rather than five half-built screens. Shift
swapping between cleaners, invoicing, customer portals and mobile apps were all
consciously left out.

---

## 7. Project structure

```
cleaning-shift-planner/
├── database/
│   ├── schema.sql              10 tables, MySQL 8 / MariaDB 10.4+
│   └── setup.php               creates the DB, applies the schema, seeds
├── backend/
│   ├── public/
│   │   ├── index.php           front controller: routes + error envelope
│   │   ├── router.php          router for PHP's built-in server
│   │   └── .htaccess           Apache rewrite
│   ├── src/
│   │   ├── Config.php, Database.php, bootstrap.php
│   │   ├── Http/               Request, Response, Router, Validator, ApiException
│   │   ├── Auth/               HMAC tokens, current-user resolution
│   │   ├── Repository/         ShiftRepository (queries + JSON shaping)
│   │   ├── Service/            Rules, ConflictChecker, SubstituteFinder,
│   │   │                       ShiftService, AbsenceService, FieldWorkService,
│   │   │                       CoverageService, AuditLog, Notifier
│   │   ├── Controller/         one per resource
│   │   └── Demo/Seeder.php     the fictitious dataset
│   └── tests/api_test.php      139 end-to-end assertions
└── frontend/
    ├── src/
    │   ├── api/                typed client: HTTP + in-browser mock
    │   ├── components/         ShiftDrawer, shared UI primitives
    │   ├── pages/              Planner, Absences, Activity, My day, Login
    │   ├── lib/                formatting, toasts
    │   └── styles.css          design tokens, light + dark
    ├── tests/mockApi.test.ts   91 assertions against the mock backend
    └── scripts/                test runner, single-file bundler
```

No Composer and no runtime npm dependencies beyond React — the API is plain
PHP 8 with a small PSR-4 autoloader, which keeps "clone and run" honest.

---

## 8. API reference

All responses are JSON. Errors share one envelope:

```json
{ "error": { "code": "DOUBLE_BOOKED", "message": "Already booked at Willow Care Home, 08:00-12:00.",
             "details": { "conflicts": [ ... ] } } }
```

| Method | Path | Role | Purpose |
|---|---|---|---|
| `GET` | `/api/health` | public | liveness + database check |
| `GET` | `/api/demo/accounts` | public | demo logins for the sign-in screen |
| `POST` | `/api/auth/login` | public | sign in, returns a bearer token |
| `GET` | `/api/auth/me` | any | current user |
| `GET` | `/api/meta` | any | sites, staff, competences, rule constants |
| `GET` | `/api/shifts` | any | week board (cleaners get only their own) |
| `POST` | `/api/shifts` | supervisor | create a visit |
| `GET` | `/api/shifts/{id}` | any | one visit |
| `PATCH` | `/api/shifts/{id}` | supervisor | move a visit |
| `GET` | `/api/shifts/{id}/candidates` | supervisor | ranked substitutes |
| `GET` | `/api/shifts/{id}/activity` | supervisor | that visit's history |
| `POST` | `/api/shifts/{id}/assign` | supervisor | staff it (overrides go here) |
| `POST` | `/api/shifts/{id}/unassign` | supervisor | take the cleaner off |
| `POST` | `/api/shifts/{id}/cancel` | supervisor | cancel, reason required |
| `POST` | `/api/shifts/{id}/check-in` | assignee / supervisor | start work |
| `POST` | `/api/shifts/{id}/check-out` | assignee / supervisor | finish work |
| `PATCH` | `/api/shifts/{id}/tasks/{taskId}` | assignee / supervisor | tick a checklist item |
| `GET` | `/api/absences` | any | active absences |
| `POST` | `/api/absences` | any (own) / supervisor | **the main workflow** |
| `DELETE` | `/api/absences/{id}` | own / supervisor | cancel an absence |
| `GET` | `/api/activity` | supervisor | audit trail + outbox |
| `GET` | `/api/coverage` | supervisor | KPIs and workload |
| `POST` | `/api/demo/reset` | supervisor | rebuild the fictitious data |

---

## 9. Demo-environment statement

- Every person, customer site, address and phone number is invented. E-mail
  addresses use the reserved `.example` TLD and cannot resolve or receive mail.
- The database (`cleaning_shift_demo`) is created solely for this demo.
- Nothing is sent anywhere. Messages a production system would SMS or e-mail are
  written to a `notifications` table and displayed in the in-app Outbox.
- There are no credentials for, or connections to, any third-party or company
  system.
