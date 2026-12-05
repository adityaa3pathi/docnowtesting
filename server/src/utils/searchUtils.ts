/**
 * searchUtils.ts — Shared search utilities for smart/fuzzy catalog search.
 *
 * Provides:
 *  - normalizeSearchTerm()  — strips special chars, lowercases
 *  - buildCatalogSearchWhere() — builds Prisma OR clause for normalized + fallback matching
 *  - fuzzyScore()           — lightweight relevance scoring
 *  - rankSearchResults()    — sorts results by relevance
 */

// ─── Normalization ──────────────────────────────────────────────────────────

/**
 * Normalize a search term by:
 *  1. Trimming whitespace
 *  2. Converting to lowercase
 *  3. Stripping all non-alphanumeric characters
 *
 * Examples:
 *  "P-19"       → "p19"
 *  "CBC Test"   → "cbctest"
 *  "Vitamin-D"  → "vitamind"
 *  "  Hello! "  → "hello"
 */
export function normalizeSearchTerm(input: string): string {
    if (!input) return '';
    return input.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Normalize purpose / description text for database indexing and fast search.
 * Strips special characters, lowercases, and strips spaces (consistent with normalizeSearchTerm).
 */
export function normalizePurposeForSearch(input?: string | null): string {
    if (!input) return '';
    return normalizeSearchTerm(input);
}

// ─── Prisma Where Clause Builder ────────────────────────────────────────────

/**
 * Build a Prisma-compatible `where` fragment for catalog search.
 *
 * Uses an OR condition across:
 *  - searchName contains normalizedQuery (fast indexed name match)
 *  - searchPurpose contains normalizedQuery (fast indexed purpose match)
 *  - name contains originalQuery (case-insensitive substring fallback)
 *  - purpose contains originalQuery (case-insensitive substring fallback)
 *
 * Returns the OR clause to be spread into an existing `where` object.
 */
export function buildCatalogSearchWhere(search: string, opts: { categories?: boolean } = {}): { OR: any[] } {
    const trimmed = search.trim();
    const normalized = normalizeSearchTerm(trimmed);

    const conditions: any[] = [];

    // Tokenize the query: "culture swab" → ["culture", "swab"]
    const tokens = trimmed
        .toLowerCase()
        .split(/[\s\-_,&]+/)
        .map(t => t.replace(/[^a-z0-9]/g, ''))
        .filter(t => t.length > 0);

    if (tokens.length > 1) {
        // Multi-token: require ALL tokens present in searchName OR ALL tokens in searchPurpose
        conditions.push({
            AND: tokens.map(token => ({ searchName: { contains: token } })),
        });
        conditions.push({
            AND: tokens.map(token => ({ searchPurpose: { contains: token } })),
        });
    } else if (normalized.length > 0) {
        // Single token: match in searchName or searchPurpose
        conditions.push({ searchName: { contains: normalized } });
        conditions.push({ searchPurpose: { contains: normalized } });
    }

    // Fallback: natural-language case-insensitive substring match on name and purpose
    if (trimmed.length > 0) {
        conditions.push({ name: { contains: trimmed, mode: 'insensitive' } });
        conditions.push({ purpose: { contains: trimmed, mode: 'insensitive' } });
        // Customer search: also items in an active category whose name holds every word of the query
        // ("Full Body" finds the "Full Body Checkups" packages though no package name says it).
        const words = categoryQueryWords(trimmed);
        if (opts.categories && words.length) {
            conditions.push({
                categories: { some: { category: { isActive: true, AND: words.map((w) => ({ name: { contains: w, mode: 'insensitive' } })) } } },
            });
        }
    }

    // If somehow both are empty (shouldn't happen), return a no-op
    if (conditions.length === 0) {
        return { OR: [{ name: { contains: '', mode: 'insensitive' } }] };
    }

    return { OR: conditions };
}

// ─── Fuzzy Scoring ──────────────────────────────────────────────────────────

/**
 * Compute a relevance score (0–100) for a search query against a candidate text.
 *
 * Scoring tiers:
 *  100 — Exact normalized match
 *   80 — searchName starts with the normalized query
 *   70 — Query is contained within candidate
 *   60 — All tokens from the query found in the candidate
 *   40–59 — Partial token overlap (proportional)
 *   20 — Levenshtein boost for short queries within edit distance 2
 *    0 — No meaningful match
 */
export function fuzzyScore(query: string, candidateName: string): number {
    if (!query || !candidateName) return 0;

    const normalizedQuery = normalizeSearchTerm(query);
    const normalizedCandidate = normalizeSearchTerm(candidateName);

    if (!normalizedQuery || !normalizedCandidate) return 0;

    // Tier 1: Exact normalized match
    if (normalizedCandidate === normalizedQuery) return 100;

    // Tier 2: Candidate starts with query (e.g., "cbc" matches "CBC Test")
    if (normalizedCandidate.startsWith(normalizedQuery)) return 80;

    // Tier 3: Query is contained within candidate
    if (normalizedCandidate.includes(normalizedQuery)) return 70;

    // Tier 4: Token-level matching
    // Split the original query into tokens and check against normalized candidate
    const queryTokens = query
        .trim()
        .toLowerCase()
        .split(/[\s\-_]+/)
        .filter(Boolean)
        .map(t => t.replace(/[^a-z0-9]/g, ''))
        .filter(t => t.length > 0);

    if (queryTokens.length > 0) {
        const matchedTokens = queryTokens.filter(token =>
            normalizedCandidate.includes(token)
        );
        const matchRatio = matchedTokens.length / queryTokens.length;

        if (matchRatio === 1) return 60; // All tokens matched
        if (matchRatio > 0) return Math.round(40 + matchRatio * 19); // 40–59 proportional
    }

    // Tier 5: Levenshtein distance for short queries (typo tolerance)
    if (normalizedQuery.length <= 8 && normalizedCandidate.length <= 30) {
        const distance = levenshteinDistance(
            normalizedQuery,
            normalizedCandidate.substring(0, normalizedQuery.length + 2)
        );
        if (distance <= 1) return 25;
        if (distance <= 2) return 15;
    }

    return 0;
}

export interface SearchCandidate {
    name: string;
    purpose?: string | null;
    description?: string | null;
    /** The item's categories, as the catalog query includes them. Only isActive === true counts. */
    categories?: { category: { name: string; isActive?: boolean } }[];
}

/**
 * The query's words for category matching: split on anything that is not a letter or digit, words under
 * 3 letters dropped. So "d", "hb" or "a b c" never pull in whole categories, "vitamin d" matches on
 * "vitamin", and "women's health" on "women" + "health", which the database can match as plain substrings.
 */
export function categoryQueryWords(query: string): string[] {
    return query.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 3);
}

/** Same rule as the database condition in buildCatalogSearchWhere: every query word appears in the category name. */
export function categoryMatches(query: string, categoryName: string): boolean {
    const words = categoryQueryWords(query);
    const name = categoryName.toLowerCase();
    return words.length > 0 && words.every((w) => name.includes(w));
}

/**
 * Field weights adhering to e-commerce and healthcare industry ranking standards:
 * - Direct Name Match (Weight: 1.0): Highest user intent (e.g. searching "Thyroid" -> Thyroid Profile)
 * - Description/Purpose Match (Weight: 0.6): Intent-to-concept discovery (e.g. searching "diabetes" -> HbA1c)
 * - Multi-Field Bonus (Up to +15 pts): Rewards products matching in both name and description
 */
export function multiFieldFuzzyScore(
    query: string,
    candidate: SearchCandidate
): number {
    if (!query || !candidate?.name) return 0;

    const nameScore = fuzzyScore(query, candidate.name);
    // Primary descriptive text is curated `purpose`, fallback to `description`
    const descText = candidate.purpose || candidate.description || null;
    const descScore = descText ? fuzzyScore(query, descText) : 0;

    if (nameScore === 0 && descScore === 0) return 0;

    // Both match: apply multi-field relevance boost
    if (nameScore > 0 && descScore > 0) {
        const bonus = Math.min(15, Math.round(descScore * 0.15));
        return nameScore + bonus;
    }

    if (nameScore > 0) {
        return nameScore;
    }

    // Description-only match: scaled by 0.6 so direct title matches maintain priority
    return Math.round(descScore * 0.6);
}

/**
 * Which band a result sorts in: 2 when its name clearly matches (exact, prefix, contains or every word,
 * fuzzyScore 60+), 1 when it sits in an active category the query names, 0 otherwise (partial or typo
 * name matches, description-only matches). Within a band, the usual relevance score decides.
 */
export function searchTier(query: string, candidate: SearchCandidate): number {
    if (fuzzyScore(query, candidate.name) >= 60) return 2;
    return (candidate.categories ?? []).some(({ category }) => category.isActive === true && categoryMatches(query, category.name)) ? 1 : 0;
}

/**
 * Sort results by fuzzy relevance score (descending).
 * Uses multi-field weighted scoring across product title and description/purpose.
 * Items with score 0 are kept at the end in their original order.
 */
export function rankSearchResults<T extends SearchCandidate>(
    results: T[],
    query: string
): T[] {
    if (!query || !query.trim() || results.length === 0) return results;

    const keyed = results.map((item) => ({ item, tier: searchTier(query, item), score: multiFieldFuzzyScore(query, item) }));
    // Higher band first, then higher score; if tied, preserve original order
    return keyed.sort((a, b) => b.tier - a.tier || b.score - a.score).map(({ item }) => item);
}

// ─── Internal Helpers ───────────────────────────────────────────────────────

/**
 * Compute Levenshtein edit distance between two strings.
 * Uses the standard dynamic-programming approach, optimized with a single-row buffer.
 */
function levenshteinDistance(a: string, b: string): number {
    const m = a.length;
    const n = b.length;

    if (m === 0) return n;
    if (n === 0) return m;

    // Single-row DP: prev[j] represents distance from a[0..i-1] to b[0..j]
    const prev = new Array<number>(n + 1);
    for (let j = 0; j <= n; j++) prev[j] = j;

    for (let i = 1; i <= m; i++) {
        let prevDiag = prev[0];
        prev[0] = i;

        for (let j = 1; j <= n; j++) {
            const temp = prev[j];
            if (a[i - 1] === b[j - 1]) {
                prev[j] = prevDiag;
            } else {
                prev[j] = 1 + Math.min(prevDiag, prev[j], prev[j - 1]);
            }
            prevDiag = temp;
        }
    }

    return prev[n];
}
