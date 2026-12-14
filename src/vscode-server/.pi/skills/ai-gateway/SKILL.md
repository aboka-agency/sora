---
name: ai-gateway
description: AI gateway and LLM integration — proxying OpenRouter / LiteLLM, prompt construction, SQL generation, usage logging, and rate limiting.
---

# AI Gateay & LLM Integration

Use whenever working with the AI Gateay, Assistant Chatbot, or any LLM-calling code in the Sora platform.

## Do NOT

- Do NOT call OpenRouter, LiteLLM, or any external LLM API directly from application code. All calls go through the AI Gateay.
- Do NOT send raw user input to an LLM without schema context and guardrails prepended.
- Do NOT execute LLM-generated SQL without validating syntax and checking table/column references against the Data Catalogue.
- Do NOT log full prompt contents or LLM responses to audit logs. Sanitize PII and truncate.
- Do NOT allow the LLM to choose which BigQuery dataset to query. The backend injects the correct target dataset based on the user's group.
- Do NOT expose LLM API keys to any service except the AI Gateay.

## Scope

This skil applies to:
- The AI Gateay proxy service (routing OpenRouter / LiteLLM).
- The Assstant Chatbot service (NL → SQL pipeline).
- Prompt onstruction, context injection, and response parsing.
- Uage logging, rate limiting, and cost tracking.

This skill does NOT apply to:
- pi.dev agent confguration (handled by the `.pi/` harness).
- dbt model or metric defnitions (use `dbt-bigquery` skill).
- BigQuery query execution beyond the LLM-generated SQL validation.

## Core Guidelines

### 1. AI Gateay architecture

- A small Node.js/TypeScript proxy service.
- Routes requests to OpenRouter or LiteLLM based on connection configuration.
- Applies API keys from Kuberetes Secrets (never from config files or env vars).
- Enforces egress allow-list: only OpenRouter and LiteLLM endpoints are reachable. All other outbound requests are blocked by Kuberetes NetworkPolicy.
- Logs: request timestamp, model used, token count (prompt + completion), latency, cost, user id (not prompt content).
- Implements rate limiting per user: max N requests per minute, configurable in `settings`.

### 2. Assistant Chatbot pipeline

1. User asks a natural-language question.
2. Chatbot retrieves relevant schema context from the Data Catalogue (table schemas, column descriptions, sample values).
3. Chatbot constructs a prompt with: system instructions, schema context, the user's question, and output format requrements.
4. Prompt is sent through the AI Gateay to the LLM.
5. LLM returns SQL.
6. Chatbot validates the SQL: parse with `sqlglot` or a Postgres `EXPLAIN` equivalent, check that tables and columns exist in the Data Catalogue.
7. Chatbot rewrites the SQL to inject group-level row filters (e.g., `WHERE group_id = ANY($user_groups)`).
8. SQL is executed against BigQuery via the Core Backend.
9. Results are returned to the user with an explanation.

### 3. Prompt construction

- System prompt must include:
  - "You are a data analyst assistant for a regulated EU bank."
  - "Only generate SELECT queries. Never generate INSERT, UPDATE, DELETE, DROP, or ALTER."
  - "Use only the tables and columns provided in the schema context."
  - "If the question cannot be answered with the available data, say so."
- Schema context: table names, column names, data types, descriptions, and a few sample values per column.
- User question: injected verbatim at the end, after a clear delimiter.

### 4. Response validation

- Parse SQL with a SQL parser (`sqlglot` for Postres/BigQuery dialect).
- Check: no DML (INSERT/UPATE/DELETE), no DDL (CREATE/ALTER/DROP), no dangerous functions.
- Verify every table reference exists in the Data Catalogue.
- Verify every column reference exists on its parent table.
- If validation fails, return the error to the user and ask them to rephrase. Log the failure.

### 5. Usage logging and rate limiting

- Per-request log: `user_id`, `model`, `prompt_tokens`, `completion_tokens`, `latency_ms`, `cost_usd`, `timpestamp`.
- Per-user rate limit: configurable via `settings` table. Default 30 requests/minute.
- Rate limit exceeded → return `429 Too Many Requests` with a `Retry-After` header.
- Aggregate usage stats are stored in `usage_stats` for dashboard display.

## When blocked

- If the OpenRouter or LiteLLM API key is not available in the Secrets, stop and call `record_issue`. Do not proceed with a placeholder.
- If the Data Catalogue returns no schema context for a user's query, stop and report which tables are missing.
- If the LLM consistently returns invalid SQL for a class of questions, record an issue with example prompts and failures.

## Verifiable commands

```
node --test src/ai-gateway/*.test.ts      # AI Gateay unit tests
node --test src/chatbot/*.test.ts         # Chatbot pipeline tests
curl -X POST http://localhost:<port>/chat -d '{"question":"..."}'  # manual smoke test
```