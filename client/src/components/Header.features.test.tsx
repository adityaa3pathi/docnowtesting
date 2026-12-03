// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ consult: false }));
vi.mock('next/link', () => ({ default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));
vi.mock('next/navigation', () => ({ usePathname: () => '/' }));
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/lib/api', () => ({ getApiUrl: () => 'http://localhost:5000/api' }));
vi.mock('@/contexts/LocationContext', () => ({
    useLocation: () => ({ selectedCity: 'Jaipur', selectedPincode: '302001', updateCity: vi.fn(), updatePincode: vi.fn(), checkAndSetPincode: vi.fn(), serviceabilityStatus: 'idle' }),
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1', mobile: '9000000000', name: 'Asha' }, isAuthenticated: true, logout: vi.fn() }) }));
vi.mock('@/contexts/CartContext', () => ({ useCart: () => ({ cartCount: 0 }) }));
vi.mock('@/contexts/AuthGateContext', () => ({ useAuthGate: () => ({ openAuthDialog: vi.fn() }) }));
vi.mock('@/contexts/FeaturesContext', () => ({ useFeature: (k: string) => (k === 'consult' ? m.consult : false) }));
vi.mock('./global-search/GlobalSearch', () => ({ GlobalSearch: () => null }));
vi.mock('./DocnowLogo', () => ({ DocnowLogo: () => null }));
const { Header } = await import('./Header');
const { Footer } = await import('./Footer');

beforeAll(() => { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; });

let root: ReturnType<typeof createRoot>;
async function render(node: React.ReactNode) {
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root.render(node));
}
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; });

const links = (prefix: string) => Array.from(document.body.querySelectorAll('a')).filter((a) => a.getAttribute('href')?.startsWith(prefix));

describe('consult links follow the consult flag', () => {
    it('off: no Consult a Doctor or Doctor dashboard link in the header or footer', async () => {
        m.consult = false;
        await render(<><Header /><Footer /></>);
        expect(links('/consult')).toHaveLength(0);
        expect(links('/doctor')).toHaveLength(0);
        expect(document.body.textContent).not.toContain('Consult a Doctor');
        // The lab half is untouched.
        expect(links('/search').length).toBeGreaterThan(0);
    });

    it('on (or a tester): the links are back', async () => {
        m.consult = true;
        await render(<><Header /><Footer /></>);
        expect(links('/consult').length).toBeGreaterThan(0);
        expect(links('/doctor').length).toBeGreaterThan(0);
    });
});
