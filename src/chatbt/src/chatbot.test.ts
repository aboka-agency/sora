/**
 * Assistant Chatbot tests — prompt builder, SQL validator, and full pipeline.
 *
 * Uses `node:test` + `node:assert` (project standard). No real network calls.
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { buildPrompt } from './prompt-builder.js';
import type { SchemaTable, PromptInput } from './prompt-builder.js';
import { validateAndInject } from './sql-validator.js';
import type { ValidationResult } from './sql-validator.js';
import { handleChat, DEFAULT_PORT } from './index.js';
import type { ChatbotDeps } from './index.js';

// ---- default port ----

describe('DEFAULT_PORT', () => {
    it('defaults to 3002 so it does not collide with AI Gateway (3001)', () => {
        assert.equal(DEFAULT_PORT, 3002);
    });
});

// ---- shared fixtures ----

const SAMPLE_SCHEMA: SchemaTable[] = [
    {
        name: 'customers',
        columns: [
            { name: 'id', dataType: 'INT64', description: 'Primary key' },
            { name: 'name', dataType: 'STRING', description: 'Customer name' },
            { name: 'group_id', dataType: 'INT64', description: 'Group FK' },
        ],
    },
    {
        name: 'orders',
        columns: [
            { name: 'id', dataType: 'INT64' },
            { name: 'customer_id', dataType: 'INT64', description: 'FK to customers' },
            { name: 'amount', dataType: 'FLOAT64' },
            { name: 'group_id', dataType: 'INT64' },
        ],
    },
];

// ---- prompt-builder tests ----

describe('buildPrompt', () => {
    it('generates system prompt with bank analyst persona and safety rules', () => {
        const input: PromptInput = { question: 'How many customers?', schemaContext: [] };
        const result = buildPrompt(input);

        assert.ok(result.systemPrompt.includes('data analyst assistant'));
        assert.ok(result.systemPrompt.includes('regulated EU bank'));
        assert.ok(result.systemPrompt.includes('SELECT queries'));
        assert.ok(result.systemPrompt.includes('INSERT'));
        assert.ok(result.systemPrompt.includes('DELETE'));
        assert.ok(result.systemPrompt.includes('DROP'));
    });

    it('includes schema context in the user prompt', () => {
        const input: PromptInput = {
            question: 'Show all orders',
            schemaContext: SAMPLE_SCHEMA,
        };
        const result = buildPrompt(input);

        // Schema context must include table names and columns
        assert.ok(result.userPrompt.includes('customers'));
        assert.ok(result.userPrompt.includes('orders'));
        assert.ok(result.userPrompt.includes('id'));
        assert.ok(result.userPrompt.includes('name'));
        assert.ok(result.userPrompt.includes('customer_id'));
        assert.ok(result.userPrompt.includes('amount'));
    });

    it('includes the user question verbatim in the user prompt', () => {
        const question = 'What is the total order amount per customer?';
        const input: PromptInput = { question, schemaContext: SAMPLE_SCHEMA };
        const result = buildPrompt(input);

        assert.ok(result.userPrompt.includes(question));
    });

    it('produces deterministic output (pure function)', () => {
        const input: PromptInput = { question: 'test', schemaContext: SAMPLE_SCHEMA };
        const a = buildPrompt(input);
        const b = buildPrompt(input);
        assert.equal(a.systemPrompt, b.systemPrompt);
        assert.equal(a.userPrompt, b.userPrompt);
    });
});

// ---- sql-validator tests ----

describe('validateAndInject', () => {
    it('rejects INSERT statement', () => {
        const result = validateAndInject(
            'INSERT INTO customers (name) VALUES ("evil")',
            SAMPLE_SCHEMA,
        );
        assert.equal(result.valid, false);
        assert.ok(result.errors.some((e) => e.toLowerCase().includes('insert')));
    });

    it('rejects UPDATE statement', () => {
        const result = validateAndInject(
            'UPDATE customers SET name = "hacked" WHERE id = 1',
            SAMPLE_SCHEMA,
        );
        assert.equal(result.valid, false);
        assert.ok(result.errors.some((e) => e.toLowerCase().includes('update')));
    });

    it('rejects DELETE statement', () => {
        const result = validateAndInject(
            'DELETE FROM customers WHERE id = 1',
            SAMPLE_SCHEMA,
        );
        assert.equal(result.valid, false);
        assert.ok(result.errors.some((e) => e.toLowerCase().includes('delete')));
    });

    it('rejects DROP statement', () => {
        const result = validateAndInject('DROP TABLE customers', SAMPLE_SCHEMA);
        assert.equal(result.valid, false);
        assert.ok(result.errors.some((e) => e.toLowerCase().includes('drop')));
    });

    it('rejects ALTER and CREATE statements', () => {
        for (const sql of [
            'ALTER TABLE customers ADD COLUMN foo STRING',
            'CREATE TABLE hackers (id INT64)',
            'TRUNCATE TABLE customers',
        ]) {
            const result = validateAndInject(sql, SAMPLE_SCHEMA);
            assert.equal(result.valid, false, `should reject: ${sql}`);
        }
    });

    it('rejects reference to non-existent table', () => {
        const result = validateAndInject(
            'SELECT * FROM nonexistent_table',
            SAMPLE_SCHEMA,
        );
        assert.equal(result.valid, false);
        assert.ok(result.errors.some((e) => e.includes('nonexistent_table')));
    });

    it('rejects reference to non-existent column', () => {
        const result = validateAndInject(
            'SELECT fake_column FROM customers',
            SAMPLE_SCHEMA,
        );
        assert.equal(result.valid, false);
        assert.ok(result.errors.some((e) => e.includes('fake_column')));
    });

    it('passes valid SELECT with known tables and columns', () => {
        const result = validateAndInject(
            'SELECT id, name FROM customers',
            SAMPLE_SCHEMA,
        );
        assert.equal(result.valid, true);
        assert.ok(result.sql);
        assert.ok(result.sql.includes('SELECT'));
    });

    it('passes SELECT * with known table', () => {
        const result = validateAndInject(
            'SELECT * FROM customers',
            SAMPLE_SCHEMA,
        );
        assert.equal(result.valid, true);
        assert.ok(result.sql);
    });

    it('passes SELECT with JOIN across known tables', () => {
        const result = validateAndInject(
            'SELECT c.name, o.amount FROM customers c JOIN orders o ON c.id = o.customer_id',
            SAMPLE_SCHEMA,
        );
        assert.equal(result.valid, true);
        assert.ok(result.sql);
    });

    it('passes SELECT with qualified column names (table.column)', () => {
        const result = validateAndInject(
            'SELECT customers.id, customers.name FROM customers',
            SAMPLE_SCHEMA,
        );
        assert.equal(result.valid, true);
        assert.ok(result.sql);
    });

    it('injects group_id filter when no WHERE clause exists', () => {
        const result = validateAndInject(
            'SELECT id, name FROM customers',
            SAMPLE_SCHEMA,
        );
        assert.equal(result.valid, true);
        assert.ok(result.sql!.includes('WHERE'));
        assert.ok(result.sql!.includes('group_id = ANY($user_groups)'));
    });

    it('appends group_id filter to existing WHERE clause', () => {
        const result = validateAndInject(
            'SELECT id, name FROM customers WHERE id > 0',
            SAMPLE_SCHEMA,
        );
        assert.equal(result.valid, true);
        assert.ok(result.sql!.includes('group_id = ANY($user_groups)'));
        // Should preserve the original condition
        assert.ok(result.sql!.includes('id > 0'));
    });

    it('injects group_id filter before ORDER BY', () => {
        const result = validateAndInject(
            'SELECT id, name FROM customers ORDER BY name',
            SAMPLE_SCHEMA,
        );
        assert.equal(result.valid, true);
        assert.ok(result.sql!.includes('WHERE group_id = ANY($user_groups)'));
        // WHERE should come before ORDER BY
        const whereIdx = result.sql!.indexOf('WHERE');
        const orderByIdx = result.sql!.indexOf('ORDER BY');
        assert.ok(whereIdx < orderByIdx);
    });

    it('injects group_id filter before GROUP BY', () => {
        const result = validateAndInject(
            'SELECT group_id, COUNT(*) FROM customers GROUP BY group_id',
            SAMPLE_SCHEMA,
        );
        assert.equal(result.valid, true);
        const whereIdx = result.sql!.indexOf('WHERE');
        const groupByIdx = result.sql!.indexOf('GROUP BY');
        assert.ok(whereIdx < groupByIdx);
    });

    it('injects group_id filter before LIMIT', () => {
        const result = validateAndInject(
            'SELECT id, name FROM customers LIMIT 10',
            SAMPLE_SCHEMA,
        );
        assert.equal(result.valid, true);
        const whereIdx = result.sql!.indexOf('WHERE');
        const limitIdx = result.sql!.indexOf('LIMIT');
        assert.ok(whereIdx < limitIdx);
    });
});

// ---- full pipeline tests ----

describe('handleChat (full pipeline)', () => {
    /** Mock catalogue returning the sample schema. */
    function mockCatalogue(): SchemaTable[] {
        return SAMPLE_SCHEMA;
    }

    /** Mock LLM that returns a JSON envelope with the given SQL. */
    function mockLLM(sql: string, explanation = 'Here are the results.') {
        return async (_system: string, _user: string): Promise<string> => {
            return JSON.stringify({ sql, explanation });
        };
    }

    /** Mock BigQuery that returns canned rows. */
    function mockBigQuery(rows: Record<string, unknown>[]) {
        return async (_sql: string): Promise<Record<string, unknown>[]> => {
            return rows;
        };
    }

    it('runs full pipeline: question → mock LLM → validated SQL → mock BigQuery → result', async () => {
        const deps: ChatbotDeps = {
            fetchCatalogue: async () => mockCatalogue(),
            fetchLLM: mockLLM('SELECT id, name FROM customers'),
            executeQuery: mockBigQuery([{ id: 1, name: 'Acme' }]),
        };

        const result = await handleChat('Show me all customers', deps);

        assert.ok(result.answer.length > 0);
        assert.ok(result.sql.includes('SELECT'));
        assert.ok(result.sql.includes('group_id = ANY($user_groups)'));
        assert.equal(result.results.length, 1);
        assert.equal(result.results[0].name, 'Acme');
        assert.ok(result.answer.includes('Here are the results.'));
    });

    it('returns error answer when LLM generates invalid SQL', async () => {
        const deps: ChatbotDeps = {
            fetchCatalogue: async () => mockCatalogue(),
            fetchLLM: mockLLM('DROP TABLE customers'),
            executeQuery: mockBigQuery([]),
        };

        const result = await handleChat('Delete all customers', deps);

        // Should not execute the SQL — results should be empty
        assert.equal(result.results.length, 0);
        // Answer should indicate failure
        assert.ok(
            result.answer.toLowerCase().includes('did not pass'),
            `answer was: ${result.answer}`,
        );
    });

    it('returns error answer when LLM references non-existent table', async () => {
        const deps: ChatbotDeps = {
            fetchCatalogue: async () => mockCatalogue(),
            fetchLLM: mockLLM('SELECT * FROM secrets'),
            executeQuery: mockBigQuery([]),
        };

        const result = await handleChat('Show me secrets', deps);

        assert.equal(result.results.length, 0);
        assert.ok(
            result.answer.toLowerCase().includes('did not pass') ||
                result.answer.toLowerCase().includes('does not exist'),
            `answer was: ${result.answer}`,
        );
    });

    it('includes the generated SQL in the response even on validation failure', async () => {
        const sql = 'DROP TABLE customers';
        const deps: ChatbotDeps = {
            fetchCatalogue: async () => mockCatalogue(),
            fetchLLM: mockLLM(sql),
            executeQuery: mockBigQuery([]),
        };

        const result = await handleChat('Drop customers table', deps);

        // The raw (invalid) SQL should still be returned for transparency
        assert.equal(result.sql, sql);
    });
});
