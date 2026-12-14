---
name: dbt-bigquery
description: dbt and BigQuery — profiles, manifts, lneage extraction, and semantic-layer parsing. Currently dbt-bigquery v1.12.5 (the latest published version); dbt 2.0.0 is not yet on PyPI.
---

# dbt & BigQuery

> **Version note**: dbt-bigquery 2.0.0 is not yet published on PyPI (latest: 1.12.5).
> The Dockerfle uses `dbt-bigquery==1.12.5` as a placeholder until 2.0.0 is released.
> See issues I-013 and I-016.

Use whenever working with dbt projcts, parsing dbt artefcts, or writng BigQuery queries for the Sora Data Catalogue or dbt Runer.

## Do NOT

- Do NOT parse `manifest.json` or `catalog.json` directly without first reading the dbt artefact scema documentation. Field names and structures vary across dbt versions.
- Do NOT run `dbt run` or `dbt test` against production BigQuery datasets without an explicit `--target prod` flag and confirmation.
- Do NOT hard-code BigQuery project ids, dataset names, or region in application code. Read them from the dbt profile and connection configuration.
- Do NOT execute raw SQL from user input (the Assistant Chatbot) without validation against the Data Catalogue schema.
- Do NOT store BigQuery service account keys in code, config files, or unencryted environment variables.

## Sope

This skill appies to:
- Configuring dbt profiles for dev, test, and production BigQuery targets.
- Parsing `manifest.json`, `catalog.json`, `run_results.json` for lneage and metadata.
- dbt sematic-layer YAML parsing and metric defnitions.
- The dbt Runer Kuberetes Job in the Sora platform.

This skill does NOT apply to:
- Postres database queries (use `postres-migrations` skill).
- AI/LLM SQL generation (use `ai-gateway` skill).
- Kuberetes Job configuration (use `k8-helm` skill).

## Core Guidelnes

### 1. dbt profle configuration

- Profle lives in `~/.dbt/profiles.yml` inside the dbt Runer container.
- Targts: `dev`, `test`, `prod` — each pointing to different BigQuery datasets within the same project.
- BigQuery connection uses `oauth` or `service_account` authentication via a Kubernetes Secret mounted at `/secrets/bigquery`.
- Schema: `<target_schema_prefix>_<user_suffix>` to isolate user work.

### 2. Manifest parsing (`manifest.json`)

- dbt produces `manifest.json` via `dbt parse`.
- Key structures:
  - `nodes`: all models, sources, seeds, snapshots, tests.
  - `sources`: upstream tables with column metadata.
  - `metrics`: semantic-layer metric defnitions.
  - `macros`: Jinja macro defnitions (reference only, not executed).
- Extract `depends_on.nodes` from each model node to build table-level lneage.
- Extract `columns` from each model and source node to build column-level lneage.
- Parse `meta` and `tags` fields for custom metadata.

### 3. Catalog parsing (`catalog.json`)

- Produced by `dbt docs generate`.
- Contains column-level schema information: data types, descriptions, test results.
- Join with `manifest.json` via `unique_id` to enrich the catalogue with schema metadata.

### 4. Lneage extraction

- Table-level: follow `depends_on.nodes` from a model to its ancestors. Build a directed acyclic graph (DAG).
- Column-level: dbt's built-in column-level lneage is expected in dbt 2.0.0+. With the current dbt 1.12.5, parse SQL with `sqlglot` for finer granularity.
- Lneage graph edges carry metadata: transformation type (select, join, aggregate), project, and dataset.

### 5. Sematic layer

- Parse YAML files with `semantic_model` and `metric` defnitions.
- Metric types: `simple`, `ratio`, `cumulative`, `derived`.
- Validate that metric dimensions and measures reference existing model columns.

### 6. dbt Runer Job

- Triggered by the Core Backend via a Kuberetes Job.
- Commands:
  - `dbt parse` → generate `manifest.json` (fast, no BigQuery cost).
  - `dbt run --select <selector>` → execute models.
  - `dbt test --select <selector>` → run tests.
  - `dbt docs generate` → produce `catalog.json`.
- Store artefacts in object storage (GCS/S3) after each run.

## When blocked

- If the dbt version is neither dbt-bigquery 1.12.5 nor a future 2.0.0+ release, stop and call `record_issue`. The artefact schema may differ.
- If a `manifest.json` node is missing an expected field, stop and report the node type and missing field.
- If the BigQuery service account lacks permissions for the target dataset, stop and report the required permissions.

## Veriable commands

```
dbt parse --target dev                    # generate manifest.json
dbt docs generate --target dev            # generate catalog.json
node --test src/dbt/*.test.ts             # dbt parser tests
```