# Usage reporting: reading the views

The `reporting` schema (migration `supabase/migrations/20261207000200_reporting_views.sql`, Usage
tracking U.6) is the admin console's step 1: plain SQL views over the server-written
`platform_events` ledger (U.2) and the daily `usage_snapshots` (U.5). The admin console (`/admin`) covers the everyday
questions; use these for anything it doesn't show.

## Where to run them

Open the Supabase dashboard for `edamame-legal-flow` → **SQL Editor** → **New query**, paste a
query from below, and **Run**. Save the ones you use often with **Save** (they appear under
*Private* / *Shared* in the editor's sidebar).

The SQL editor runs as `postgres`, which can read the `reporting` schema. Nothing else can:
`anon`/`authenticated` have no access, and the schema is deliberately **not** in Settings → API →
*Exposed schemas*. Never add it there: the views read service-role-only tables, so exposing the
schema would publish every account's usage over the public API.

All dates are **UTC**. "This month" below means the current UTC calendar month.

## The views

| View | One row per | What's in it |
|---|---|---|
| `reporting.monthly_usage_by_account` | account per month | `account_kind` (`firm` for cloud events with a firm, `user` for local mode or a cloud user with no firm yet), `account_id`, `firm_name`, `storage_mode` (`cloud`, `local` or `cloud+local`), `active_users`, `cases_opened`/`cases_closed`/`clients_created`, `ai_calls`, `ai_failures`, `ai_cost_usd`, `ai_calls_unpriced`, and calls + cost per feature (`edie_*`, `eligibility_*`, `task_plan_*`, `task_additions_*`, `passport_scan_*`) |
| `reporting.ai_cost_by_feature_model` | day × feature × model | `calls`, `failures`, `unpriced_calls`, input/cached/output/thinking token sums, `cost_usd`, `cache_hit_rate` (cached ÷ input tokens) |
| `reporting.active_users` | day (last 90 days) | daily / weekly (trailing 7 days) / monthly (trailing 30 days) active users, each split `_local` / `_cloud`. Active = any ledger event that day. Someone who used both modes counts in both splits, so local + cloud can exceed the total |
| `reporting.latest_snapshot` | cloud firm | the newest `usage_snapshots` row: case/client/task/template/file totals, `file_bytes_total`, `active_members`, `cases_by_visa` |

Things to keep in mind:

- **Local-mode numbers are informative, not authoritative.** They come from the browser and can be
  missing, duplicated across devices, or altered. Only cloud firms get server-side snapshots.
- **`cost_usd` is a lower bound when `unpriced_calls > 0`.** A model missing from
  `api/_lib/aiPricing.ts` is recorded with a null cost, never zero. Also check that the pricing
  table has been verified against Google's pricing page (its first rows were placeholders).
- **Snapshots are taken once a day** at 17:00 UTC by the `/api/cron/usage-snapshot` cron job (`api/_lib/cron/usageSnapshot.ts`), so
  `latest_snapshot` can be up to a day old.

## Saved queries

### Top 10 accounts by AI cost this month

```sql
select account_kind, account_id, firm_name, storage_mode, active_users,
       ai_calls, ai_failures, ai_cost_usd, ai_calls_unpriced,
       edie_cost_usd, eligibility_cost_usd, task_plan_cost_usd,
       task_additions_cost_usd, passport_scan_cost_usd
from reporting.monthly_usage_by_account
where month = date_trunc('month', now() at time zone 'utc')::date
order by ai_cost_usd desc
limit 10;
```

### Free-tier cost (placeholder)

There are no plans yet (Phase C). Until there are, this treats "would be on a free tier" as
**local-mode accounts and firms with one active member**. Change the `where` once the real tier
rules exist.

```sql
-- TODO(Phase C): replace the free-tier rule with the real plan assignment.
with this_month as (
  select *
  from reporting.monthly_usage_by_account
  where month = date_trunc('month', now() at time zone 'utc')::date
),
free_tier as (
  select m.*
  from this_month m
  left join reporting.latest_snapshot s on s.firm_id = m.firm_id
  where m.account_kind = 'user'                    -- local mode (or no firm yet)
     or coalesce(s.active_members, 1) <= 1         -- solo firm
)
select count(*)                                    as accounts,
       sum(ai_calls)                               as ai_calls,
       sum(ai_cost_usd)                            as ai_cost_usd,
       round(avg(ai_cost_usd), 4)                  as avg_cost_per_account,
       percentile_cont(0.9) within group (order by ai_cost_usd) as p90_cost_per_account
from free_tier;
```

### Edie cache hit rate (last 30 days)

How much of Edie's input is served from the prompt cache (U.1). Higher is cheaper.

```sql
select day, model, calls, input_tokens, cached_tokens, cache_hit_rate, cost_usd
from reporting.ai_cost_by_feature_model
where feature = 'edie'
  and day >= (now() at time zone 'utc')::date - 30
order by day desc, model;

-- One number for the whole period:
select round(sum(cached_tokens)::numeric / nullif(sum(input_tokens), 0), 4) as cache_hit_rate
from reporting.ai_cost_by_feature_model
where feature = 'edie'
  and day >= (now() at time zone 'utc')::date - 30;
```

### Local vs cloud active users

```sql
-- Today's daily / weekly / monthly actives, split by storage mode.
select *
from reporting.active_users
where day = (now() at time zone 'utc')::date;

-- Monthly actives over the last 90 days (one point per week).
select day, monthly_active, monthly_active_local, monthly_active_cloud
from reporting.active_users
where extract(isodow from day) = 1
order by day;
```

### AI cost per day, all features

```sql
select day, sum(calls) as calls, sum(failures) as failures, sum(cost_usd) as cost_usd,
       sum(unpriced_calls) as unpriced_calls
from reporting.ai_cost_by_feature_model
where day >= (now() at time zone 'utc')::date - 30
group by day
order by day desc;
```

### Biggest cloud firms by storage

```sql
select firm_name, as_of, active_members, cases_total, cases_open, files_total,
       pg_size_pretty(file_bytes_total) as storage, cases_by_visa
from reporting.latest_snapshot
order by file_bytes_total desc
limit 10;
```

### Refresh today's snapshot by hand

The cron does this daily; run it yourself after applying the migration, or to refresh today's rows:

```sql
select public.snapshot_all_firms();                       -- today (UTC); returns firms snapshotted
select * from public.compute_usage_snapshot('<firm uuid>'); -- one firm's counts, writes nothing
```
