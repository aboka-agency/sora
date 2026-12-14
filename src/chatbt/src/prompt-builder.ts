/**
 * Prompt builder for the Assistant Chatbot.
 *
 * Pure function — no side effects, no network, fully deterministic.
 * Constructs system + user prompts from schema context and user question.
 */

// ---- public types ----

export interface SchemaColumn {
    name: string;
    dataType?: string;
    description?: string;
}

export interface SchemaTable {
    name: string;
    columns: SchemaColumn[];
}

export interface PromptInput {
    question: string;
    schemaContext: SchemaTable[];
}

export interface PromptOutput {
    systemPrompt: string;
    userPrompt: string;
}

// ---- constants ----

const SYSTEM_PROMPT = [
    'You are a data analyst assistant for a regulated EU bank.',
    '',
    'Rules you must follow:',
    '- Only generate SELECT queries. Never generate INSERT, UPDATE, DELETE, DROP, ALTER, TRUNCATE, or any other DML/DDL.',
    '- Use only the tables and columns provided in the schema context below.',
    '- If the question cannot be answered with the available data, say so explicitly.',
    '- Return your response as a JSON object with two fields:',
    '  "sql": the generated SQL query (a single SELECT statement),',
    '  "explanation": a concise explanation of what the query does.',
    '- Do not wrap the JSON in markdown fences or any other text. Output only the JSON object.',
].join('\n');

// ---- builder ----

/**
 * Build system and user prompts from schema context and a user question.
 *
 * The system prompt encodes safety rules and output format. The user prompt
 * includes the schema context and the question verbatim.
 */
export function buildPrompt(input: PromptInput): PromptOutput {
    const schemaSection = formatSchemaContext(input.schemaContext);

    const userPrompt = [
        '## Schema Context',
        '',
        'The following tables and columns are available:',
        '',
        schemaSection,
        '',
        '## Question',
        '',
        input.question,
    ].join('\n');

    return {
        systemPrompt: SYSTEM_PROMPT,
        userPrompt,
    };
}

// ---- internal helpers ----

function formatSchemaContext(tables: SchemaTable[]): string {
    if (tables.length === 0) {
        return '(No schema context available — inform the user that no data is accessible.)';
    }

    return tables
        .map((table) => {
            const header = `### ${table.name}`;
            if (table.columns.length === 0) {
                return `${header}\n  (no column metadata)`;
            }
            const cols = table.columns
                .map((col) => {
                    const parts = [`  - ${col.name}`];
                    if (col.dataType) parts.push(` (${col.dataType})`);
                    if (col.description) parts.push(`: ${col.description}`);
                    return parts.join('');
                })
                .join('\n');
            return `${header}\n${cols}`;
        })
        .join('\n\n');
}
