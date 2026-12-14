/**
 * AI Gateway egress allow-list.
 *
 * Only requests to allow-listed hosts are permitted. The default set
 * includes api.openrouter.ai and api.litellm.ai. Set
 * `ALLOWED_UPSTREAM_HOSTS` (comma-separated) to override.
 *
 * Traceability: System Design §9 — "blocks any non-allow-listed destination".
 */

export type AllowlistChecker = Set<string>;

const DEFAULT_HOSTS = ['api.openrouter.ai', 'api.litellm.ai'];

function parseHosts(raw: string): string[] {
    return raw
        .split(',')
        .map((h) => h.trim())
        .filter((h) => h.length > 0);
}

export function createAllowlistChecker(): AllowlistChecker {
    const raw = process.env.ALLOWED_UPSTREAM_HOSTS;
    const hosts = raw !== undefined ? parseHosts(raw) : DEFAULT_HOSTS;
    return new Set(hosts);
}

function extractHostname(url: string): string | null {
    if (url === '') return null;
    try {
        // If the URL has no scheme, prepend one so URL can parse it.
        const u = new URL(
            url.includes('://') ? url : `https://${url}`,
        );
        return u.hostname;
    } catch {
        return null;
    }
}

export function isAllowed(checker: AllowlistChecker, url: string): boolean {
    const hostname = extractHostname(url);
    if (hostname === null) return false;
    return checker.has(hostname);
}
