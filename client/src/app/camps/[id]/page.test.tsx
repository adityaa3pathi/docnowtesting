// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
    get: vi.fn(),
    post: vi.fn(),
    push: vi.fn(),
    toastError: vi.fn(),
    toastSuccess: vi.fn(),
    capture: vi.fn(),
}));
vi.mock('@/lib/api', () => ({ default: { get: m.get, post: m.post } }));
vi.mock('next/navigation', () => ({ useParams: () => ({ id: 'camp-1' }), useRouter: () => ({ push: m.push, back: vi.fn() }) }));
vi.mock('@/contexts/AuthContext', () => ({
    useAuth: () => ({ user: { mobile: '9999999999', email: 'a@b.c' }, isAuthenticated: true, isInitialized: true }),
}));
vi.mock('react-hot-toast', () => ({ default: { error: m.toastError, success: m.toastSuccess } }));
vi.mock('@sentry/nextjs', () => ({ captureException: m.capture }));
// jsdom has no ResizeObserver; the bar's layout is not under test.
vi.mock('@/components/layout/StickyBottomBar', () => ({
    StickyBottomBar: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

const CAMP = {
    id: 'camp-1',
    name: 'Winter Health Camp',
    description: null,
    location: 'Community Hall',
    city: 'Jaipur',
    pincode: '302001',
    startDate: '2099-01-10T00:00:00Z',
    endDate: '2099-01-12T00:00:00Z',
    price: 500,
    items: [{ id: 'ci-1', catalogItemId: 'cat-1', catalogItem: { id: 'cat-1', name: 'CBC', partnerCode: 'CBC', type: 'TEST' } }],
};
const PATIENTS = [
    { id: 'pat-self', name: 'Asha Rao', relation: 'Self', dob: '1990-05-01T00:00:00Z' },
    { id: 'pat-mum', name: 'Meena Rao', relation: 'Mother', dob: '1960-02-03T00:00:00Z' },
];
const ORDER = { bookingId: 'bk-1', razorpayOrderId: 'order_1', amount: 50000, currency: 'INR', keyId: 'rzp_test' };

type RzpOptions = { handler: (r: object) => Promise<void>; modal: { ondismiss: () => void } };
const rzpOpen = vi.fn();
const Razorpay = vi.fn(function () { return { on: vi.fn(), open: rzpOpen }; });
const lastRzp = () => (Razorpay.mock.calls as unknown as RzpOptions[][]).at(-1)![0];

const checkoutCalls = () => m.post.mock.calls.filter((c) => c[0] === '/camps/checkout');
const keysSent = () => checkoutCalls().map((c) => (c[2] as { headers: Record<string, string> }).headers['x-idempotency-key']);
const lastKey = () => keysSent().at(-1);
const refusal = (code: string, error = `server: ${code}`, status = 409) =>
    Object.assign(new Error(code), { response: { status, data: { code, error } } });

/** Answers checkout with `checkout` (by call number), and verify with `verify`. */
function serve(checkout: (n: number) => unknown, verify: () => unknown = () => ({ data: { status: 'confirmed' } })) {
    let n = 0;
    m.post.mockImplementation(async (url: string) => {
        if (url === '/profile/patients/ensure-self') return { data: {} };
        if (url === '/promos/validate') return { data: { discountAmount: 100 } };
        const answer = url === '/camps/checkout' ? checkout(n++) : url === '/payments/verify' ? verify() : new Error(`unexpected post ${url}`);
        if (answer instanceof Error) throw answer;
        return answer;
    });
}

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const buttons = () => Array.from(document.querySelectorAll('button'));
const payButton = () => buttons().find((b) => /^(Pay & Register|Register for Free)/.test(b.textContent?.trim() ?? ''))!;

let root: ReturnType<typeof createRoot> | null = null;

/** Opens the page: a fresh module each time, as after a reload, so only sessionStorage carries over. */
async function open() {
    if (root) act(() => root!.unmount());
    vi.resetModules();
    const { default: CampRegistrationPage } = await import('./page');
    document.body.innerHTML = '';
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root!.render(<CampRegistrationPage />));
    await flush();
    expect(document.body.textContent).toContain('Winter Health Camp');
}

async function pay() {
    await act(async () => payButton().click());
    await flush();
}

/** Closes the popup, so the page takes the next click. */
function dismiss() {
    act(() => lastRzp().modal.ondismiss());
}

async function choosePatient(name: string) {
    const card = buttons().find((b) => b.textContent?.includes(name))!;
    await act(async () => card.click());
}

async function setDob(value: string) {
    const input = document.querySelector('input[type="date"]') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
        setter.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
}

async function applyPromo(code: string) {
    const input = document.querySelector('input[placeholder="ENTER PROMO CODE"]') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
        setter.call(input, code);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => buttons().find((b) => b.textContent?.trim() === 'Apply')!.click());
    await flush();
}

async function toggleWallet() {
    await act(async () => (document.querySelector('input[type="checkbox"]') as HTMLInputElement).click());
}

beforeEach(() => {
    sessionStorage.clear();
    for (const f of Object.values(m)) f.mockReset();
    Razorpay.mockClear();
    rzpOpen.mockClear();
    Object.defineProperty(window, 'Razorpay', { configurable: true, value: Razorpay });
    m.get.mockImplementation(async (url: string) => {
        if (url === '/camps/camp-1') return { data: CAMP };
        if (url === '/profile/patients') return { data: PATIENTS };
        if (url === '/profile/wallet') return { data: { balance: 1000 } };
        throw new Error(`unexpected get ${url}`);
    });
    serve(() => ({ data: ORDER }));
});

afterEach(() => {
    if (root) act(() => root!.unmount());
    root = null;
    document.body.innerHTML = '';
});

describe('camp checkout: idempotency key', () => {
    it('sends a key the server accepts, and the same key for a second click on the same registration', async () => {
        await open();
        await pay();
        dismiss();
        await pay();
        expect(keysSent()).toHaveLength(2);
        expect(keysSent()[0]).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
        expect(keysSent()[1]).toBe(keysSent()[0]);
        expect(checkoutCalls()[0][1]).toMatchObject({ campId: 'camp-1', patientId: 'pat-self', dob: '1990-05-01' });
    });

    it('keeps the key across a reload', async () => {
        await open();
        await pay();
        const first = lastKey();
        await open();
        await pay();
        expect(lastKey()).toBe(first);
    });

    it('gives a changed person a new key, and the first key again when changed back', async () => {
        await open();
        await pay();
        dismiss();
        const first = lastKey();
        await choosePatient('Meena Rao');
        await pay();
        dismiss();
        expect(lastKey()).not.toBe(first);
        expect(checkoutCalls().at(-1)![1]).toMatchObject({ patientId: 'pat-mum' });
        await choosePatient('Asha Rao');
        await pay();
        expect(lastKey()).toBe(first);
    });

    it('keeps the key when only the date of birth changes, and sends the new date', async () => {
        await open();
        await pay();
        dismiss();
        const first = lastKey();
        await setDob('1991-06-02');
        await pay();
        expect(lastKey()).toBe(first);
        expect(checkoutCalls().at(-1)![1]).toMatchObject({ dob: '1991-06-02' });
    });

    it('gives a new key for a promo and for the wallet', async () => {
        await open();
        await pay();
        dismiss();
        const plain = lastKey();
        await applyPromo('doc20');
        await pay();
        dismiss();
        const promo = lastKey();
        expect(checkoutCalls().at(-1)![1]).toMatchObject({ promoCode: 'DOC20' });
        expect(promo).not.toBe(plain);
        await toggleWallet();
        await pay();
        expect(lastKey()).not.toBe(promo);
        expect(lastKey()).not.toBe(plain);
    });

    it('forgets the key once the registration is free and confirmed', async () => {
        serve(() => ({ data: { ...ORDER, amount: 0, status: 'confirmed' } }));
        await open();
        await pay();
        expect(m.toastSuccess).toHaveBeenCalledWith('Registration confirmed!');
        const first = lastKey();
        await open();
        await pay();
        expect(lastKey()).not.toBe(first);
    });

    it('keeps the key when the free registration is still pending, with the pending toast and no success claim', async () => {
        serve(() => ({ data: { bookingId: 'bk-0', status: 'payment_received_booking_pending', amount: 0 } }));
        await open();
        await pay();
        expect(m.push).toHaveBeenCalledWith('/profile?tab=bookings');
        expect(m.toastSuccess).toHaveBeenCalledWith('Payment received. We are confirming your registration; check My Bookings shortly.', { duration: 8000 });
        expect(m.toastSuccess).not.toHaveBeenCalledWith('Registration confirmed!');
        expect(Razorpay).not.toHaveBeenCalled();
        const first = lastKey();
        await open();
        await pay();
        expect(lastKey()).toBe(first);
    });

    it.each(['confirmed', 'refunded_due_to_partner_error', 'payment_received_booking_pending'])('forgets the key once paid (verify says %s)', async (status) => {
        serve(() => ({ data: ORDER }), () => ({ data: { status } }));
        await open();
        await pay();
        const first = lastKey();
        await act(async () => lastRzp().handler({ razorpay_payment_id: 'pay_1', razorpay_order_id: 'order_1', razorpay_signature: 'sig' }));
        expect(m.push).toHaveBeenCalledWith('/profile?tab=bookings');
        await open();
        await pay();
        expect(lastKey()).not.toBe(first);
    });

    it('keeps the key when verify fails', async () => {
        serve(() => ({ data: ORDER }), () => new Error('Network Error'));
        await open();
        await pay();
        const first = lastKey();
        await act(async () => lastRzp().handler({ razorpay_payment_id: 'pay_1', razorpay_order_id: 'order_1', razorpay_signature: 'sig' }));
        await open();
        await pay();
        expect(lastKey()).toBe(first);
    });

    it.each(['IDEMPOTENCY_KEY_ENDED', 'IDEMPOTENCY_KEY_REUSED'])('retries %s exactly once with a fresh key, and recovers', async (code) => {
        serve((n) => (n === 0 ? refusal(code) : { data: ORDER }));
        await open();
        await pay();
        expect(keysSent()).toHaveLength(2);
        expect(keysSent()[1]).not.toBe(keysSent()[0]);
        expect(Razorpay).toHaveBeenCalledTimes(1);
        expect(m.toastError).not.toHaveBeenCalled();
        dismiss();
        await pay();
        expect(lastKey()).toBe(keysSent()[1]);
    });

    it('shows a second refusal without a third try', async () => {
        serve(() => refusal('IDEMPOTENCY_KEY_ENDED', 'That checkout attempt has ended. Please try again.'));
        await open();
        await pay();
        expect(keysSent()).toHaveLength(2);
        expect(m.toastError).toHaveBeenCalledWith('That checkout attempt has ended. Please try again.');
        expect(Razorpay).not.toHaveBeenCalled();
    });

    it('does not retry IN_PROGRESS, shows its message and keeps the key', async () => {
        serve((n) => (n === 0 ? refusal('IDEMPOTENCY_IN_PROGRESS', 'Your booking is still being set up. Please try again in a moment.') : { data: ORDER }));
        await open();
        await pay();
        expect(keysSent()).toHaveLength(1);
        expect(m.toastError).toHaveBeenCalledWith('Your booking is still being set up. Please try again in a moment.');
        await pay();
        expect(keysSent()[1]).toBe(keysSent()[0]);
    });

    it('reports INVALID_IDEMPOTENCY_KEY to Sentry with a generic message', async () => {
        serve(() => refusal('INVALID_IDEMPOTENCY_KEY', 'Invalid idempotency key', 400));
        await open();
        await pay();
        expect(m.capture).toHaveBeenCalledTimes(1);
        expect(m.toastError).toHaveBeenCalledWith('Failed to initiate checkout. Please try again.');
        expect(keysSent()).toHaveLength(1);
    });
});

describe('camp checkout: a retry whose registration is already paid', () => {
    const PAID = { razorpay_payment_id: 'pay_1', razorpay_order_id: 'order_1', razorpay_signature: 'sig' };
    // The server's replay of a paid booking: a status, and no Razorpay order to pay twice.
    const replay = (status: string) => ({ data: { bookingId: 'bk-1', status, amount: 50000, currency: 'INR', idempotent: true } });

    /** Pays, verify fails (the key stays), the page is reloaded and Pay pressed again. */
    async function payThenRetry(status: string) {
        serve((n) => (n === 0 ? { data: ORDER } : replay(status)), () => new Error('Network Error'));
        await open();
        await pay();
        await act(async () => lastRzp().handler(PAID));
        expect(Razorpay).toHaveBeenCalledTimes(1);
        Razorpay.mockClear();
        m.push.mockReset();
        m.toastSuccess.mockReset();
        m.toastError.mockReset();
        await open();
        await pay();
        expect(keysSent()[1]).toBe(keysSent()[0]);
    }

    it('pending: no Razorpay, My Bookings, and the key stays for the next retry', async () => {
        await payThenRetry('payment_received_booking_pending');
        expect(Razorpay).not.toHaveBeenCalled();
        expect(m.push).toHaveBeenCalledWith('/profile?tab=bookings');
        expect(m.toastSuccess).toHaveBeenCalledWith('Payment received. We are confirming your registration; check My Bookings shortly.', { duration: 8000 });
        await open();
        await pay();
        expect(lastKey()).toBe(keysSent()[0]);
    });

    it('confirmed: no Razorpay, My Bookings, a success toast, and the key goes', async () => {
        await payThenRetry('confirmed');
        expect(Razorpay).not.toHaveBeenCalled();
        expect(m.push).toHaveBeenCalledWith('/profile?tab=bookings');
        expect(m.toastSuccess).toHaveBeenCalledWith('Registration confirmed!');
        await open();
        await pay();
        expect(lastKey()).not.toBe(keysSent()[0]);
    });

    it('refunded: no Razorpay, My Bookings, the refund toast, and the key goes', async () => {
        await payThenRetry('refunded_due_to_partner_error');
        expect(Razorpay).not.toHaveBeenCalled();
        expect(m.push).toHaveBeenCalledWith('/profile?tab=bookings');
        expect(m.toastError).toHaveBeenCalledWith('We could not register you with the lab, so your payment is being refunded.', { duration: 8000 });
        await open();
        await pay();
        expect(lastKey()).not.toBe(keysSent()[0]);
    });

    it('an unpaid replay (no status) still reopens the same Razorpay order', async () => {
        serve((n) => ({ data: n === 0 ? ORDER : { ...ORDER, idempotent: true } }));
        await open();
        await pay();
        dismiss();
        await pay();
        expect(Razorpay).toHaveBeenCalledTimes(2);
        expect((Razorpay.mock.calls as unknown as { order_id: string }[][]).map((c) => c[0].order_id)).toEqual(['order_1', 'order_1']);
    });

    it('shows the server\'s error for a person already registered, without a retry or Razorpay', async () => {
        serve(() => refusal('CAMP_ALREADY_REGISTERED', 'This person is already registered for this camp. Check My Bookings.'));
        await open();
        await pay();
        expect(keysSent()).toHaveLength(1);
        expect(m.toastError).toHaveBeenCalledWith('This person is already registered for this camp. Check My Bookings.');
        expect(Razorpay).not.toHaveBeenCalled();
    });
});
