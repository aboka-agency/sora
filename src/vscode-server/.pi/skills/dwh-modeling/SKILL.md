---
name: dwh-modeling
description: Kimball dimensional modeling for dbt and BigQuery — fact/dimension tables, grain, star/snowflake schema, SCD types 0–2, conformed dimensions, and source→staging→marts lineage.
---

# Data-Warehouse Modeling (Kimball)

Use whenever designing or reviewing dbt models, BigQuery tables, or the
source → staging → marts pipeline for the Sora data warehouse. Apply Kimball
dimensional modeling: start from the business process, declare the grain, and
build conformed dimensions before wiring up fact tables.

## Do NOT

- Do NOT create fact or dimension tables without declaring the grain first.
  Every fact row must be uniquely identifiable at the stated grain.
- Do NOT mix grains in one fact table (e.g. one-row-per-order facts and
  one-row-per-order-line facts in the same model).
- Do NOT invent surrogate keys, business keys, or naming conventions that
  diverge from the existing conformed dimensions in the warehouse.
- Do NOT store SCD Type 1 attributes in a Type 2 dimension if history must be
  preserved — overwrites destroy historical fact joins.
- Do NOT reference `dbt` staging models from marts directly without an
  intermediate transform; always route marts through the staging layer.
- Do NOT hard-code BigQuery project, dataset, or partition values inside models.
  Resolve them from `dbt_project.yml`, profiles, or `{{ ref() }}` sources.

## Scope

This skill applies to:
- Designing star and snowflake schemas with fact and dimension tables.
- Declaring and enforcing grain on fact and dimension models.
- Choosing and implementing SCD types 0, 1, and 2 in dbt snapshots/models.
- Building conformed dimensions shared across multiple fact tables.
- Tracing lineage from raw sources → staging → marts (and documenting it).

This skill does NOT apply to:
- dbt profile, artifact (manifest/catalog), or semantic-layer parsing (use `dbt-bigquery` skill).
- Postgres schema/migration design (use `postgres-migratins` skill).
- Kubernetes deployment of the dbt runner (use `k8-helm` skill).
- AI/LLM SQL generation (use `ai-gateway` skill).

## Core Guidelines

### 1. Fact vs dimension tables

- **Dimension** tables describe the "who, what, where, when" of the business.
  They hold descriptive attributes (text, codes, flags), are relatively small,
  and are keyed by a surrogate key plus a natural/business key.
- **Fact** tables record measurable business events or states. They hold
  numeric measures (quantity, amount, counts) and foreign keys to dimensions,
  and are usually the largest, fastest-growing tables.
- Rule of thumb: if a column is a numeric measure that you want to sum or
  average, it belongs in a fact table; if it filters, groups, or describes
  rows, it belongs in a dimension.

### 2. Grain declaration

- The grain is the semantic statement of what one row in a table means
  (e.g. "one row per order line item per day").
- Declare it explicitly in the model description/header and keep the SQL group
  by keys aligned with it.
- All measures and foreign keys must be consistent with the grain. A wrong or
  silent grain is the most common source of double-counting.

### 3. Star vs snowflake schema

- **Star**: fact table at the center, each dimension denormalized into a single
  wide table joined by one surrogate-key join. Fewer joins, simpler queries,
  preferred default for analytics and BigQuery columnar scan patterns.
- **Snowflake**: dimensions normalized into sub-dimensions, producing more joins
  and smaller, more normalized dimension tables. Use only when a dimension
  hierarchy is reused across many conformed dimensions and storage/normalization
  outranks query simplicity — otherwise keep the star.
- Prefer star unless normalization is demonstrably required; keep joins to
  surrogate keys with no intermediate lookups in hot paths.

### 4. SCD types (0–2)

- **Type 0 — retain original**: the attribute is fixed and never updated. Use
  for immutable attributes (birth date, original order id).
- **Type 1 — overwrite**: update the row in place, losing history. Simple and
  cheap; use when history does not matter (correcting a typo, a current-status
  flag).
- **Type 2 — add new row**: keep full history by adding a new row with
  `valid_from`/`valid_to` (or `dbt_valid_from`/`dbt_valid_to`) and a current-row
  flag. Use when historical fact joins must remain accurate (product price,
  customer segments). Costs more storage and requires surrogate keys.
- Trade-off: Type 2 preserves history but expands storage and complicates joins
  (range or current-row filters); Type 1 is simpler but destroys history. Choose
  per attribute based on whether the historical value is analytical gold.

### 5. Conformed dimensions

- A **conformed dimension** has a single, shared definition and key used
  consistently across multiple fact tables (e.g. one customer dimension shared
  by orders, returns, and subscriptions).
- Build dimensions once in the staging/marts layer, expose them via `{{ ref() }}`,
  and never re-derive the same entity in a fact model with a new key.
- Conformance is what lets you combine facts from different processes in one
  BigQuery query without keys drifting.

### 6. Lineage: source → staging → marts

- **Source**: raw, untouched upstream tables (dbt `source()`). Add no
  transformations beyond light column selection.
- **Staging**: cleaned, renamed, typed, and deduplicated versions of sources.
  One staging model per source table; keep it 1:1 with the source.
- **Marts**: business-facing dimensional models (facts and dimensions) built
  only from staging via `{{ ref() }}`. This is the only layer downstream
  consumers read.
- Document the lineage in `dbt` DAG form (`dbt ls --resource-type model`) and
  keep each model a single logical transform so the graph stays readable.

## When blocked

- If an existing conformed dimension is missing or has no documented grain,
  stop and call `record_issue`. Do not invent a new key or grain that would
  fork the shared definition.
- If the required SCD history semantics are ambiguous (overwrite vs append),
  stop and call `record_issue`; guessing silently corrupts historical fact joins.
- If BigQuery table partitioning/clustering requirements are unclear, stop and
  call `record_issue` with the table and expected access patterns.

## Verifiable commands

```
dbt run --select staging.*              # build/refresh staging models
dbt test --select marts.fct_orders      # run uniqueness/grain tests on a fact
dbt ls --resource-type model            # print the source→staging→marts DAG
node --test src/dbt/*.test.ts           # dbt parser and lineage tests
```

## Concrete example

```yaml
# models/marts/schema.yml — declared grain and tests
version: 2

models:
  - name: fct_order_lines
    description: "One row per order line item (grain: order_id + line_number)."
    columns:
      - name: order_line_id
        description: "Surrogate key for the order line grain."
        tests:
          - unique
          - not_null
      - name: order_id
        description: "FK to dim_orders (conformed dimension, SCD 0)."
      - name: product_id
        description: "FK to dim_products (conformed dimension, SCD 2)."
      - name: quantity
        description: "Numeric measure at the line grain (summable)."
      - name: line_amount
        description: "Numeric measure at the line grain (summable)."
```
