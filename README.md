# MemberBase

Memberships with renewals, plan changes, freezes and payments. A daily job charges every period once, and each change first does what is
due, so it never matters when the job ran.

Backend only: a TypeScript HTTP API on Node.js with Fastify, Drizzle ORM and SQLite
(better-sqlite3), split into domain, application, infrastructure and api layers, with Vitest
unit and integration tests.

## How memberships are billed

| Part | Rule |
| --- | --- |
| Start | The joining fee and the first period are charged on the first day. Until then a membership is `Pending` |
| Renewal | Charged on the same day of the month, or on the last day of a shorter month. A new price counts from the next renewal |
| Plan change, billed as often | The renewal date stays. The rest of the period is charged at the new price, less what it was worth at the old one |
| Plan change, billed more or less often | A new period starts today, less what the rest of the old one was worth |
| Freeze | The renewal date moves by the frozen days. Each plan has a maximum per calendar year, 30 days by default |
| Payments | Go to the oldest charge first. What is left pays later charges, or can be refunded |
| Grace period | Charges are due at once. A membership lapses when one is still open after the grace period, 14 days by default |
| Cancellation | Takes effect after the notice period, 30 days by default, but not before the charged period is over. The last period is charged by the day |

A lapsed membership can be reinstated once everything is paid. A member has one running membership at a time.

## What is built

- **Plans** with a price, a billing period of 1 to 24 months, a joining fee, and their own grace, notice and freeze days.
- **Memberships** with the statuses `Pending`, `Active`, `Frozen`, `Lapsed` and `Cancelled`. Any other change of status is rejected with
  `409 Conflict`.
- **Renewals** by a daily job. A unique key makes sure that a period is charged once, also when two runs overlap or the server was off.
- **Plan changes** with proration, and a quote beforehand.
- **Freezes** that start now or later, and can be stopped early. Days that weren't frozen are taken off again.
- **Payments**, one at a time or as a batch from a bank file. A payment that failed can be reversed, which gives a new grace period.
- **Refunds** of money that is left, and charges that are waived.
- **Statement** per member with a running balance, also as CSV.
- **Reports**: who owes money and when their membership lapses, renewals to come, income per month, and totals per plan.
- **One writer at a time**: every write runs in one SQLite transaction that takes the write lock before it reads. Saving a stale copy
  returns `409 Conflict`.
- **Audit trail**: every insert, update and delete is written to an audit table in the same transaction, with the
  changed values, the time and the actor from the `X-Actor` header. Entity types are the class names, such as
  `Plan`, `Member`, `Membership`, `Freeze`, `Charge`, `Payment` and `Allocation`.
- **Domain events**, published after the transaction commits to any handler registered on the event dispatcher:
  - `RenewalCharged`, with the amount, for every period after the first;
  - `MembershipLapsed`, when a charge stays open too long;
  - `MembershipFrozen`, with the new renewal date;
  - `MembershipCancelled`, on the day the membership ends.

  The server only logs them; they are the hook for the features below.
- **Lists**: every list endpoint supports filters plus `page` and `pageSize` (max 100).
- **Seed data**: 120 days of ten memberships in every status, with an upgrade, a downgrade, freezes, a notice, a refund and a payment that failed.

## Not built yet

These are deliberately left for later. The domain events above and the design leave room for them:

- Family and group memberships
- Class bookings
- Entry check-in
- Discounts
- Payment gateway
- Notifications

Authentication is also outside the current scope: the `X-Actor` header only labels audit entries.

## Requirements

- Node.js 22 or later, with npm

## Build, run and test

From the repository root:

```bash
npm install
npm run build
npm test
npm start
```

`npm test` runs the unit and integration tests; `npm run test:unit` and `npm run test:integration` run one
group, and `npm run typecheck` checks the types of the source and the tests. `npm run dev` starts the API
from the TypeScript sources without a build.

The API listens on `http://localhost:5104`. On start-up it applies the migrations in `drizzle/` to a SQLite
file named `memberbase.db` in the current folder, then loads the seed data if the database is empty. Delete
the file to start over.

Settings are read from environment variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `5104` | Port to listen on |
| `HOST` | `127.0.0.1` | Address to listen on |
| `DATABASE_PATH` | `memberbase.db` | SQLite database file |
| `SEED_SAMPLE_DATA` | `true` | Load sample data into an empty database |
| `DAILY_JOB_ENABLED` | `true` | Renew, freeze, lapse and end memberships every day |
| `DAILY_JOB_TIME` | `00:05` | When to do that, in UTC |
| `LOG_LEVEL` | `info` | Log level (`fatal`, `error`, `warn`, `info`, `debug`) |

To add a migration after changing `src/infrastructure/persistence/schema.ts`:

```bash
npm run db:generate
```

## Example requests

The ids refer to the seed data in a new database: membership 1 is active on plan 1, and membership 6 lapsed.

```bash
NEXT_WEEK=$(node -p "new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10)")

# Who owes money, and what will be charged soon
curl http://localhost:5104/api/arrears
curl http://localhost:5104/api/renewals

# Add a member and start a membership
curl -X POST http://localhost:5104/api/members -H "X-Actor: user1" -H "Content-Type: application/json" \
     -d '{"code":"M-011","name":"Member 011","email":"member11@example.com"}'
curl -X POST http://localhost:5104/api/memberships -H "X-Actor: user1" -H "Content-Type: application/json" -d '{"memberId":11,"planId":1}'

# See what an upgrade costs today, and do it
curl "http://localhost:5104/api/memberships/1/plan-change?planId=2"
curl -X POST http://localhost:5104/api/memberships/1/plan-change -H "X-Actor: user1" -H "Content-Type: application/json" -d '{"planId":2}'

# Freeze a membership, and stop the freeze
curl -X POST http://localhost:5104/api/memberships/2/freeze -H "X-Actor: user1" -H "Content-Type: application/json" -d '{"until":"'$NEXT_WEEK'"}'
curl -X POST http://localhost:5104/api/memberships/2/stop-freeze -H "X-Actor: user1"

# A lapsed membership continues once everything is paid
curl -X POST http://localhost:5104/api/memberships/6/reinstate -H "X-Actor: user1"
curl -X POST http://localhost:5104/api/members/6/payments -H "X-Actor: user1" -H "Content-Type: application/json" -d '{"amount":30}'
curl -X POST http://localhost:5104/api/memberships/6/reinstate -H "X-Actor: user1"

# Book the payments of a bank file
curl -X POST http://localhost:5104/api/payment-batches -H "X-Actor: user1" -H "Content-Type: application/json" \
     -d '{"description":"Direct debit","payments":[{"memberCode":"M-010","amount":55},{"memberCode":"M-011","amount":55}]}'

# Give notice, and withdraw it
curl -X POST http://localhost:5104/api/memberships/3/cancel -H "X-Actor: user1" -H "Content-Type: application/json" -d '{"reason":"Moved away"}'
curl -X POST http://localhost:5104/api/memberships/3/withdraw-notice -H "X-Actor: user1"

# Do what is due today, which is nothing new when the job already ran
curl -X POST http://localhost:5104/api/daily-checks -H "X-Actor: user1"

# The statement of a member, the income, and what happened to a membership
curl http://localhost:5104/api/members/3/statement
curl http://localhost:5104/api/members/3/statement/export
curl http://localhost:5104/api/income
curl "http://localhost:5104/api/audit?entityType=Membership&entityId=6"
```

## Endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/plans` | List (`search`, `isActive`, paging) |
| GET | `/api/plans/{id}` | One plan |
| GET | `/api/plan-totals` | Memberships per status and monthly income per plan (the filters of plans) |
| POST | `/api/plans` | Create (`code`, `name`, `price`, `billingMonths`, optional `joiningFee`, `graceDays`, `noticeDays`, `freezeDaysPerYear`) |
| PUT | `/api/plans/{id}` | Change everything but the code and the billing period |
| POST | `/api/plans/{id}/activate`, `/deactivate` | Change the active flag |
| GET | `/api/members` | List with balances (`search`, paging) |
| GET | `/api/members/{id}` | One member |
| GET | `/api/members/{id}/statement` | Charges and payments (`from`, `to`) |
| GET | `/api/members/{id}/statement/export` | The same as CSV |
| POST | `/api/members` | Create (`code`, `name`, `email`) |
| PUT | `/api/members/{id}` | Change (`name`, `email`) |
| POST | `/api/members/{id}/payments` | Book a payment (`amount`, optional `receivedOn`, `description`) |
| POST | `/api/members/{id}/refunds` | Pay back money that is left (`amount`, optional `description`) |
| GET | `/api/memberships` | List (`search`, `memberId`, `planId`, `status`, `isEnding`, `renewsBy`, paging) |
| GET | `/api/memberships/{id}` | One membership with its freezes |
| GET | `/api/memberships/{id}/plan-change` | What another plan would cost today (`planId`) |
| POST | `/api/memberships` | Start (`memberId`, `planId`, optional `startsOn`) |
| POST | `/api/memberships/{id}/plan-change` | Change the plan (`planId`) |
| POST | `/api/memberships/{id}/freeze` | Freeze (`until`, optional `from`) |
| POST | `/api/memberships/{id}/stop-freeze` | Stop a freeze, or take back a planned one |
| POST | `/api/memberships/{id}/cancel` | Give notice (optional `reason`) |
| POST | `/api/memberships/{id}/withdraw-notice` | Withdraw it |
| POST | `/api/memberships/{id}/reinstate` | Continue a lapsed membership |
| GET | `/api/charges` | List (`memberId`, `membershipId`, `kind`, `isOpen`, `from`, `to`, paging) |
| POST | `/api/charges/{id}/waive` | Write off what is open (`reason`) |
| GET | `/api/payments` | List (`search`, `memberId`, `kind`, `isReversed`, `from`, `to`, paging) |
| GET | `/api/payments/{id}` | One payment with the charges it paid |
| POST | `/api/payment-batches` | Book several payments (`payments` with `memberCode` and `amount`, optional `receivedOn`, `description`) |
| POST | `/api/payments/{id}/reverse` | Reverse a payment (`reason`) |
| GET | `/api/arrears` | Members who owe money (paging) |
| GET | `/api/renewals` | Periods to be charged (`until`, paging) |
| GET | `/api/income` | Charged, received, refunded and credited per month (`from`, `to`, paging) |
| POST | `/api/daily-checks` | Do what is due today |
| GET | `/api/audit` | Audit entries (`entityType`, `entityId`, `action`, `actor`, `from`, `to`, paging) |

Errors use problem details:

- `400` for invalid input, with field errors, and for unreadable bodies or query values.
- `404` for unknown records.
- `409` for invalid status changes, with a `code`, and for duplicates and stale updates.
- `422` for broken business rules, with a `code` such as `too_many_freeze_days`,
  `money_owed` or `notice_given`.

## Project layout

```
src/
  domain/          Plans, members, memberships, periods, charges, payments, statements
  application/     Use cases, request validation, paging, DTOs, repository ports
  infrastructure/  Drizzle schema and repositories, change tracking with audit, events, daily job, seed data
  api/             Fastify routes, error mapping, settings, server start-up
drizzle/           Generated SQL migrations
test/
  unit/            Domain and validation rules, no database
  integration/     The HTTP API against an in-memory SQLite database, including concurrent requests
```

The calculations live in plain functions and classes without database access. Routes only read the request
and call an application service. Times come from a `Clock`, so tests use a manual clock.

## License

Released under the MIT License. See [LICENSE](LICENSE).
