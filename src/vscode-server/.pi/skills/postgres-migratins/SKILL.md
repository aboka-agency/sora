---
name: postgres-migrations
description: Postgres and migrations — schema design, node-pg-migrate discipline, backup, and stateful-set operation in Kubernetes.
---

# Postgres & Migrations

Use whenever designing tables, writing migrations, or debugging Postgres interactions in the Sora platform.

## Do NOT

- Do NOT write raw SQL queries without parameterized inputs. Use `$1`, `$2` placeholders or a query builder. Never concatenate user input into SQL strings.
- Do NOT modify an already-applied migration. Always create a new forward migration.
- Do NOT use `SERIAL` for primary keys. Use `UUID` with `gen_random_uuid()` or `IDENTITY` columns.
- Do NOT skip indexing foreign key columns. Every FK must have a btree index.
- Do NOT store secrets, tokens, or unencrypted PII in plain text columns. Use `pgcrypto` or application-level encryption.
- Do NOT run migrations in the same transaction as application logic. Migrations run in init containers or dedicated migration jobs.

## Scope

This skill applies to:
- Postgres schema design for the Sora platform (users, sessions, groups, dashboards, reports, audit logs, connections, usage stats).
- Migration authoring with `node-pg-migrate`.
- Query performance, indexing, and connection pool configuration.
- Postgres StatefulSet operation in Kubernetes.

This skill does NOT apply to:
- BigQuery schema design (use `dbt-bigquery` skill).
- Application-level query logic beyond schema and index advice.

## Core Guidelines

### 1. Schema conventions

- Table names: plural, snake_case (`users`, `audit_logs`, `dashboard_groups`).
- Column names: snake_case, descriptive (`created_at`, `updated_at`, `allowed_group_ids`).
- Every table gets: `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`.
- Use `TIMESTAMPTZ` for all timestamps. Never use `TIMESTAMP` (no timezone).
- JSON columns: use `JSONB`, not `JSON`. Add a comment describing the expected shape.

### 2. Key tables

| Table | Purpose | Key columns |
|---|---|---|
| `users` | Authenticated users | `id`, `email`, `google_sub`, `role`, `group_ids UUID[]` |
| `sessions` | User sessions | `id`, `user_id`, `expires_at`, `ip_address` |
| `groups` | User groups for dashboard visibility | `id`, `name`, `description` |
| `dashboards` | BI dashboards | `id`, `name`, `config_jsonb`, `allowed_group_ids UUID[]` |
| `reports` | Regulatory reports | `id`, `name`, `dataset_query`, `field_controls JSONB` |
| `connections` | External service configs | `id`, `type`, `name`, `encryted_config JSONB` |
| `audit_logs` | Compliance audit trail | `id`, `timestamp`, `user_id`, `action`, `details JSONB` |
| `usage_stats` | Usage statistics | `id`, `timestamp`, `metric`, `value`, `metadata JSONB` |
| `dbt_projects` | Data project metadata | `id`, `repo_url`, `branch`, `last_manifest_path` |

### 3. Migrations

- Use `node-pg-migrate` with a `migrations/` directory.
- Migration naming: `YYYYMMDDHHMMSS_description.js` (deterministic ordering).
- Every migration exports `up(pgm)` and `down(pgm)` functions.
- `up` applies the change; `down` reverts it. Never leave `down` unimplemented without a comment explaining why.
- Run migrations in an init container before the Core Backend starts.
- Do NOT run migrations from multiple replicas simultaneously. Use a leader election or run as a Kuberetes Job.

### 4. Query patterns

- Use `pg.Pool` with connection limits matching the Postgres instance capacity.
- Set `statement_timeout` to prevent runaway queries.
- Use `NOW()` for timestamps, never application-generated times.
- Batch inserts with `INSERT INTO ... SELECT * FROM unnest($1::type[])`.

### 5. Backups

- Use `pg_dump` or continuous archiving (`archive_mode = on`).
- Schedule backps via a Kuberetes CronJob.
- Store backps in object storage (GCS/S3).
- Test restoration quarterly.

## When blocked

- If the target Postgres version is below 14, stop. Older versions lack `gen_random_uuid()` and `JSONB` functions used in the schema.
- If a migration conflicts with an existing table structure, call `record_issue` with both the migration and the actual table DDL.
- If connection pooling settings are not documented for the target Postgres instance size, stop and check the provider docs.

## Verifiable commands

```
npx node-pg-migrate up   # apply pending migrations
npx node-pg-migrate down # revert last migration
node --test src/db/*.test.ts  # database integration tests
```