import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/campaigns/api', () => ({ campaigns: {} }));
vi.mock('react-hot-toast', () => ({ default: {} }));
const { withSelected } = await import('./AudienceBuilder');

describe('withSelected', () => {
    const cities = Array.from({ length: 40 }, (_, i) => ({ city: `City ${i}`, people: 40 - i }));
    const opts = (sel?: string[]) => withSelected(cities, sel, 30, (c) => c.city, (c) => c.city);

    it('shows the top choices', () => {
        expect(opts()).toHaveLength(30);
    });
    it('keeps a selected value from beyond the top, so toggling another chip cannot drop it', () => {
        const o = opts(['City 35', 'City 1']);
        expect(o).toHaveLength(31);
        expect(o[30]).toEqual({ id: 'City 35', label: 'City 35' });
    });
    it('keeps a selected value that is no longer listed at all', () => {
        expect(opts(['Atlantis']).at(-1)).toEqual({ id: 'Atlantis', label: 'Atlantis (no longer listed)' });
    });
});
