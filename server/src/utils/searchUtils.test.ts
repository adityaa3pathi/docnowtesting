import { describe, expect, it } from 'vitest';
import {
    buildCatalogSearchWhere,
    categoryMatches,
    fuzzyScore,
    multiFieldFuzzyScore,
    normalizePurposeForSearch,
    normalizeSearchTerm,
    rankSearchResults,
    searchTier,
} from './searchUtils';

describe('searchUtils', () => {
    it('normalizes catalog names for formatting-insensitive search', () => {
        expect(normalizeSearchTerm('  Vitamin-D 25 OH! ')).toBe('vitamind25oh');
        expect(normalizeSearchTerm('CBC Test')).toBe('cbctest');
        expect(normalizePurposeForSearch('Checks your blood sugar levels for diabetes management.')).toBe(
            'checksyourbloodsugarlevelsfordiabetesmanagement'
        );
    });

    it('builds single-token search with searchName and searchPurpose', () => {
        expect(buildCatalogSearchWhere('Vitamin')).toEqual({
            OR: [
                { searchName: { contains: 'vitamin' } },
                { searchPurpose: { contains: 'vitamin' } },
                { name: { contains: 'Vitamin', mode: 'insensitive' } },
                { purpose: { contains: 'Vitamin', mode: 'insensitive' } },
            ],
        });
    });

    it('builds multi-token search with AND conditions per token for name and purpose', () => {
        const result = buildCatalogSearchWhere('culture swab');
        expect(result.OR).toEqual([
            {
                AND: [
                    { searchName: { contains: 'culture' } },
                    { searchName: { contains: 'swab' } },
                ],
            },
            {
                AND: [
                    { searchPurpose: { contains: 'culture' } },
                    { searchPurpose: { contains: 'swab' } },
                ],
            },
            { name: { contains: 'culture swab', mode: 'insensitive' } },
            { purpose: { contains: 'culture swab', mode: 'insensitive' } },
        ]);
    });

    it('scores exact and prefix matches above broad contains matches', () => {
        expect(fuzzyScore('cbc', 'CBC')).toBeGreaterThan(fuzzyScore('bc', 'CBC Test'));
        expect(fuzzyScore('thyroid', 'Thyroid Profile Total')).toBeGreaterThan(0);
    });

    it('scores purpose matches and respects field weights in multiFieldFuzzyScore', () => {
        // Direct title match vs Purpose-only match
        const directTitle = { name: 'Diabetes Screening Panel', purpose: null };
        const purposeMatch = {
            name: 'HbA1c Glycated Hemoglobin Test',
            purpose: 'Monitors 3-month average blood sugar levels for diabetes diagnosis and management',
        };
        const unrelated = { name: 'Lipid Profile', purpose: 'Measures cholesterol and heart health' };

        const titleScore = multiFieldFuzzyScore('diabetes', directTitle);
        const purposeScore = multiFieldFuzzyScore('diabetes', purposeMatch);
        const unrelatedScore = multiFieldFuzzyScore('diabetes', unrelated);

        // Direct name match (starts with 'Diabetes') must rank above purpose match
        expect(titleScore).toBeGreaterThan(purposeScore);
        // Purpose match must rank substantially above unrelated item
        expect(purposeScore).toBeGreaterThan(unrelatedScore);
        expect(unrelatedScore).toBe(0);
        // Purpose score should be positive (~42)
        expect(purposeScore).toBeGreaterThan(30);
    });

    it('rewards multi-field matches with a boost when query appears in both title and purpose', () => {
        const titleOnly = { name: 'Thyroid Profile', purpose: 'General health check' };
        const bothMatch = { name: 'Thyroid Profile', purpose: 'Comprehensive test for thyroid hormone disorders' };

        const titleScore = multiFieldFuzzyScore('thyroid', titleOnly);
        const bothScore = multiFieldFuzzyScore('thyroid', bothMatch);

        expect(bothScore).toBeGreaterThan(titleScore);
    });

    it('ranks search results by relevance without mutating the input list', () => {
        const items = [
            { name: 'Vitamin B12', id: 'b12', purpose: null },
            { name: 'CBC Test', id: 'cbc', purpose: 'Complete hemogram evaluation' },
            { name: 'Complete Blood Count', id: 'full-cbc', purpose: 'Routine blood check' },
            { name: 'Hemoglobin Panel', id: 'hemo', purpose: 'Includes CBC for anemia evaluation' },
        ];

        const ranked = rankSearchResults(items, 'cbc');

        // Exact abbreviation match 'CBC Test' should be first
        expect(ranked[0].id).toBe('cbc');
        // 'Hemoglobin Panel' which matches 'CBC' only in purpose should be included after direct title matches
        const rankedIds = ranked.map(r => r.id);
        expect(rankedIds).toContain('hemo');
        // The original items array is untouched
        expect(items[0].id).toBe('b12');
    });

    it('surfaces tests when search query only matches the purpose description', () => {
        const catalog = [
            { id: '1', name: 'Thyroid Profile', purpose: 'Checks thyroid glands' },
            { id: '2', name: 'HbA1c', purpose: 'Long term blood sugar and diabetes indicator' },
            { id: '3', name: 'Lipid Profile', purpose: 'Cholesterol and cardiovascular risk' },
        ];

        const results = rankSearchResults(catalog, 'diabetes');
        expect(results[0].id).toBe('2');
        expect(results[0].name).toBe('HbA1c');
    });

    it('matches category names only when asked (customer search), never for admin searches', () => {
        const plain = buildCatalogSearchWhere('Full Body');
        expect(JSON.stringify(plain)).not.toContain('categories');
        const customer = buildCatalogSearchWhere('Full Body', { categories: true });
        expect(customer.OR).toContainEqual({
            categories: { some: { category: { isActive: true, AND: [{ name: { contains: 'full', mode: 'insensitive' } }, { name: { contains: 'body', mode: 'insensitive' } }] } } },
        });
        // Under 3 letters, no category condition at all.
        expect(JSON.stringify(buildCatalogSearchWhere('hb', { categories: true }))).not.toContain('categories');
    });

    it('matches categories by words, the same way in the database condition and the ranking', () => {
        expect(categoryMatches('full-body', 'Full Body Checkups')).toBe(true);
        expect(categoryMatches('body full', 'Full Body Checkups')).toBe(true);
        expect(categoryMatches('diabetes', 'Diabetes')).toBe(true);
        expect(categoryMatches('d', 'Diabetes')).toBe(false);
        expect(categoryMatches('a b c', 'Cardiac Biomarkers')).toBe(false);
        expect(categoryMatches("women's health", "Women's Health")).toBe(true);
        expect(categoryMatches('vitamin d', 'Vitamins & Iron')).toBe(true);
        expect(categoryMatches('thyroid', 'Diabetes')).toBe(false);
    });

    it('never ranks a category-only hit above a product whose own name matches', () => {
        const fullBody = { category: { name: 'Full Body Checkups', isActive: true } };
        const ranked = rankSearchResults([
            { id: 'pkg', name: 'DocNow Regular Health Package', categories: [fullBody] },
            { id: 'named', name: 'Full Body Advanced' },
        ], 'body full');
        expect(ranked.map((r) => r.id)).toEqual(['named', 'pkg']);
    });

    it('ranks items in a matching category above description-only matches, below direct name matches', () => {
        const fullBody = { category: { name: 'Full Body Checkups', isActive: true } };
        const catalog = [
            { id: 'urine', name: 'Acetone Ketone, Urine', purpose: 'Screens for diabetes complications' },
            { id: 'regular', name: 'DocNow Regular Health Package', purpose: null, categories: [fullBody] },
            { id: 'named', name: 'Full Body Profile', purpose: null },
        ];
        expect(rankSearchResults(catalog, 'Full Body').map((r) => r.id)).toEqual(['named', 'regular', 'urine']);

        const diabetes = { category: { name: 'Diabetes', isActive: true } };
        const sugar = [
            { id: 'urine', name: 'Acetone Ketone, Urine', purpose: 'Diabetes complications' },
            { id: 'hba1c', name: 'HbA1c', purpose: 'Three-month sugar average', categories: [diabetes] },
        ];
        expect(rankSearchResults(sugar, 'Diabetes')[0].id).toBe('hba1c');
    });

    it('ignores inactive categories, and categories without isActive, when ranking', () => {
        const pkg = (category: { name: string; isActive?: boolean }) => ({ id: 'pkg', name: 'DocNow Regular Health Package', categories: [{ category }] });
        const other = { id: 'other', name: 'Kidney Panel', purpose: 'Full body screening of kidney markers' };
        expect(searchTier('Full Body', pkg({ name: 'Full Body Checkups', isActive: false }))).toBe(0);
        expect(searchTier('Full Body', pkg({ name: 'Full Body Checkups' }))).toBe(0);
        expect(searchTier('Full Body', pkg({ name: 'Full Body Checkups', isActive: true }))).toBe(1);
        expect(rankSearchResults([other, pkg({ name: 'Full Body Checkups', isActive: true })], 'Full Body')[0].id).toBe('pkg');
    });
});
