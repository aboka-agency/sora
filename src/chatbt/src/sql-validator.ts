/**
 * SQL validator for the Assistant Chatbot.
 *
 * Pure function — no side effects. Validates LLM-generated SQL against
 * the Data Catalogue schema and injects the mandatory group-level row filter.
 *
 * Uses simple regex-based parsing (KISS). No full SQL parser dependency.
 */

// ---- public types ----

export interface SchemaColumn {
    name: string;
}

export interface SchemaTable {
    name: string;
    columns: SchemaColumn[];
}

export interface ValidationResult {
    valid: boolean;
    errors: string[];
    /** The (possibly rewritten) SQL with group filter injected. Only set when valid. */
    sql?: string;
}

// ---- constants ----

/** SQL keywords that are never allowed. Case-insensitive match. */
const FORBIDDEN_KEYWORDS = [
    'INSERT',
    'UPDATE',
    'DELETE',
    'DROP',
    'ALTER',
    'CREATE',
    'TRUNCATE',
    'GRANT',
    'REVOKE',
    'EXECUTE',
    'MERGE',
    'REPLACE',
];

const FORBIDDEN_RE = new RegExp(`\\b(${FORBIDDEN_KEYWORDS.join('|')})\\b`, 'i');

// ---- validator ----

/**
 * Validate an LLM-generated SQL string against a schema context and inject
 * the mandatory `group_id = ANY($user_groups)` row filter.
 *
 * Validation checks:
 * 1. No DML / DDL / dangerous keywords.
 * 2. All referenced tables exist in the schema.
 * 3. All referenced columns exist on their parent tables (`*` is always allowed).
 *
 * On success the returned `sql` includes the injected group filter.
 * On failure `errors` lists every violation found.
 */
export function validateAndInject(
    sql: string,
    schema: SchemaTable[],
): ValidationResult {
    const errors: string[] = [];

    // 1. Forbidden keywords
    const forbiddenMatch = FORBIDDEN_RE.exec(sql);
    if (forbiddenMatch) {
        errors.push(
            `Forbidden keyword '${forbiddenMatch[1].toUpperCase()}' is not allowed. ` +
                'Only SELECT queries are permitted.',
        );
    }

    // 2. Extract table references
    const tableNames = extractTableNames(sql);
    const schemaByName = new Map(schema.map((t) => [t.name.toLowerCase(), t]));

    for (const ref of tableNames) {
        if (!schemaByName.has(ref.toLowerCase())) {
            errors.push(
                `Table '${ref}' does not exist in the Data Catalogue. ` +
                    'Available tables: ' +
                    schema.map((t) => t.name).join(', '),
            );
        }
    }

    // 3. Extract and validate column references
    // Build a map of table → set of column names, including a "global" set for
    // unqualified columns that could belong to any table.
    const tableColumns = new Map<string, Set<string>>();
    const allColumns = new Set<string>();

    for (const table of schema) {
        const colSet = new Set(table.columns.map((c) => c.name.toLowerCase()));
        tableColumns.set(table.name.toLowerCase(), colSet);
        for (const col of table.columns) {
            allColumns.add(col.name.toLowerCase());
        }
    }

    // If there are no tables in context, we can't validate columns meaningfully
    if (schema.length > 0) {
        const columnRefs = extractColumnReferences(sql);

        for (const colRef of columnRefs) {
            // Skip * — always valid
            if (colRef.column === '*') continue;

            if (colRef.table) {
                // Qualified reference: table.column
                const tableCols = tableColumns.get(colRef.table.toLowerCase());
                if (tableCols) {
                    if (!tableCols.has(colRef.column.toLowerCase())) {
                        errors.push(
                            `Column '${colRef.column}' does not exist on table '${colRef.table}'.`,
                        );
                    }
                }
                // Table doesn't exist — already reported in table check above
            } else {
                // Unqualified reference: column must exist on at least one table
                if (!allColumns.has(colRef.column.toLowerCase())) {
                    errors.push(
                        `Column '${colRef.column}' does not exist in any known table.`,
                    );
                }
            }
        }
    }

    if (errors.length > 0) {
        return { valid: false, errors };
    }

    // 4. Inject group filter
    const injected = injectGroupFilter(sql);

    return { valid: true, errors: [], sql: injected };
}

// ---- table extraction ----

interface TableRef {
    name: string;
}

/**
 * Extract table names from FROM and JOIN clauses using simple regex.
 * Handles: `FROM table`, `FROM table AS alias`, `JOIN table`, `JOIN table ON ...`
 * Does NOT descend into subqueries (KISS).
 */
function extractTableNames(sql: string): string[] {
    const names = new Set<string>();

    // Match FROM/JOIN followed by a table name (optionally qualified with schema/dataset)
    // Pattern: keyword, optional whitespace, identifier (letters, digits, underscore, dot for schema.table)
    const fromJoinRe = /\b(?:FROM|JOIN)\s+([a-zA-Z_][a-zA-Z0-9_]*(?:\.[a-zA-Z_][a-zA-Z0-9_]*)?)/gi;

    let match: RegExpExecArray | null;
    while ((match = fromJoinRe.exec(sql)) !== null) {
        // Extract just the table portion (strip schema prefix like `dataset.table`)
        const fullName = match[1];
        const parts = fullName.split('.');
        names.add(parts[parts.length - 1]);
    }

    return [...names];
}

// ---- column extraction ----

interface ColumnRef {
    column: string;
    table?: string; // undefined if unqualified
}

/**
 * Extract column references from the SELECT clause.
 * Handles: `col`, `table.col`, `*`, `table.*`, `col AS alias`, aggregates like `COUNT(*)`.
 */
function extractColumnReferences(sql: string): ColumnRef[] {
    // Extract the SELECT clause: everything between SELECT and FROM
    const selectRe = /\bSELECT\s+(.+?)\s+FROM\b/is;
    const selectMatch = selectRe.exec(sql);

    if (!selectMatch) {
        return [];
    }

    const selectClause = selectMatch[1];
    const refs: ColumnRef[] = [];

    // Split by comma, but be careful with function calls like COUNT(a, b)
    const parts = splitSelectList(selectClause);

    for (const part of parts) {
        const trimmed = part.trim();
        if (trimmed === '') continue;

        // Extract column references from this expression
        const colRefs = parseExpression(trimmed);
        refs.push(...colRefs);
    }

    return refs;
}

/**
 * Split a SELECT column list by commas, respecting parenthesized groups
 * (e.g., function calls).
 */
function splitSelectList(clause: string): string[] {
    const parts: string[] = [];
    let depth = 0;
    let start = 0;

    for (let i = 0; i < clause.length; i++) {
        const ch = clause[i];
        if (ch === '(') {
            depth++;
        } else if (ch === ')') {
            depth--;
        } else if (ch === ',' && depth === 0) {
            parts.push(clause.slice(start, i));
            start = i + 1;
        }
    }

    // Last part
    parts.push(clause.slice(start));

    return parts;
}

/**
 * Parse a single SELECT expression to extract column references.
 * E.g., `COUNT(*)`, `c.name`, `id`, `table.*`, `MAX(amount) AS max_amt`
 */
function parseExpression(expr: string): ColumnRef[] {
    const refs: ColumnRef[] = [];

    // Remove AS alias: everything after the last ' AS ' that is outside parens
    const asRe = /\bAS\s+\w+\s*$/i;
    const cleaned = expr.replace(asRe, '').trim();

    // Handle table.*
    const starRe = /^(\w+)\.\*$/;
    const starMatch = starRe.exec(cleaned);
    if (starMatch) {
        refs.push({ column: '*', table: starMatch[1] });
        return refs;
    }

    // Handle bare *
    if (cleaned === '*') {
        refs.push({ column: '*' });
        return refs;
    }

    // Find all qualified (table.column) and unqualified (column) references
    // inside the expression, skipping function names.
    // Pattern: word.word or standalone word (not preceded by '.' and not a SQL keyword)
    const identRe = /\b([a-zA-Z_][a-zA-Z0-9_]*)(?:\.([a-zA-Z_][a-zA-Z0-9_*]*))?\b/g;

    // SQL keywords that look like identifiers but aren't column refs
    const keywords = new Set([
        'as', 'on', 'and', 'or', 'not', 'in', 'is', 'null', 'true', 'false',
        'like', 'between', 'case', 'when', 'then', 'else', 'end', 'asc', 'desc',
        'count', 'sum', 'avg', 'min', 'max', 'coalesce', 'cast', 'distinct',
        'where', 'from', 'select', 'join', 'inner', 'left', 'right', 'outer',
        'cross', 'full', 'group', 'order', 'by', 'limit', 'having', 'union',
        'all', 'any', 'exists', 'some',
    ]);

    let match: RegExpExecArray | null;
    while ((match = identRe.exec(cleaned)) !== null) {
        const word1 = match[1];
        const word2 = match[2];

        // Only process if this match position is not a function call
        // (check if the character before the match is '(' or '.' which would
        // mean it's part of a function name like SUM( or already qualified)
        if (match.index > 0) {
            const prevChar = cleaned[match.index - 1];
            if (prevChar === '.') continue; // already handled as table.column
        }

        if (word2 !== undefined) {
            // Qualified reference: table.column
            if (!keywords.has(word1.toLowerCase())) {
                refs.push({ column: word2, table: word1 });
            }
        } else {
            // Unqualified reference
            if (!keywords.has(word1.toLowerCase())) {
                refs.push({ column: word1 });
            }
        }
    }

    return refs;
}

// ---- group filter injection ----

/**
 * Inject `WHERE group_id = ANY($user_groups)` into a SELECT statement.
 *
 * - If a WHERE clause already exists, prepend the filter with AND.
 * - If no WHERE clause, insert one before GROUP BY / ORDER BY / LIMIT / HAVING
 *   or at the end of the statement.
 */
function injectGroupFilter(sql: string): string {
    const filterClause = 'group_id = ANY($user_groups)';

    // Find existing WHERE clause (outside subqueries — simple approach)
    const whereRe = /\bWHERE\b/i;
    const whereMatch = whereRe.exec(sql);

    if (whereMatch) {
        // Insert filter right after WHERE keyword
        const insertPos = whereMatch.index + whereMatch[0].length;
        return sql.slice(0, insertPos) + ' ' + filterClause + ' AND' + sql.slice(insertPos);
    }

    // No WHERE clause — find the right insertion point.
    // We want to insert before GROUP BY, ORDER BY, LIMIT, HAVING, WINDOW, or end of string.
    const trailingKeywords = /\b(GROUP\s+BY|ORDER\s+BY|LIMIT|HAVING|WINDOW)\b/i;
    const kwMatch = trailingKeywords.exec(sql);

    if (kwMatch) {
        return (
            sql.slice(0, kwMatch.index) +
            'WHERE ' +
            filterClause +
            ' ' +
            sql.slice(kwMatch.index)
        );
    }

    // No trailing clause — append at end
    const trimmed = sql.trimEnd();
    if (trimmed.endsWith(';')) {
        return trimmed.slice(0, -1) + ' WHERE ' + filterClause + ';';
    }
    return trimmed + ' WHERE ' + filterClause;
}
