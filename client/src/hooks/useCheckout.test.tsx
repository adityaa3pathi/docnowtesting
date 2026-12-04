// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CheckoutPaymentMethod } from '@/components/cart/PaymentMethodPicker';

const m = vi.hoisted(() => ({
    post: vi.fn(),
    push: vi.fn(),
    toastError: vi.fn(),
    toastSuccess: vi.fn(),
    capture: vi.fn(),
}));
vi.mock('@sentry/nextjs', () => ({ captureException: m.capture }));
vi.mock('@/lib/api', () => ({ default: { post: m.post, get: vi.fn() } }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: m.push }) }));
vi.mock('react-hot-toast', () => ({
    default: { error: m.toastError, success: m.toastSuccess },
}));
const { useCheckout } = await import('./useCheckout');

beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

const SLOT = { slot_time: '08:00 AM - 09:00 AM', stm_id: 'stm-7', slot_date: '2026-11-20' };

type Deps = Parameters<typeof import('./useCheckout').useCheckout>[0];

function deps(paymentMethod: CheckoutPaymentMethod, over: Partial<Deps> = {}): Deps {
    return {
        slots: [SLOT],
        selectedTime: SLOT.slot_time,
        selectedDate: '2026-11-20',
        selectedAddressId: 'addr-1',
        selectedAddress: { id: 'addr-1', line1: '1 Road', city: 'Jaipur', pincode: '302001' },
        cartId: 'cart-1',
        appliedPromo: null,
        useWallet: false,
        billingPatientId: 'self',
        isSlotLocked: true,
        cartItems: [{ testCode: 'test_1', testName: 'CBC' }],
        refreshCart: async () => {},
        paymentMethod,
        ...over,
    };
}

let seen: ReturnType<typeof useCheckout> | null = null;
function mount(paymentMethod: CheckoutPaymentMethod, over: Partial<Deps> = {}) {
    function Probe() {
        seen = useCheckout(deps(paymentMethod, over));
        return null;
    }
    const root = createRoot(document.createElement('div'));
    act(() => root.render(<Probe />));
    return root;
}

// Reading window.Razorpay is the only way into the checkout popup (script load or construction),
// so counting reads proves the pay-on-collection path never touches it.
let razorpayReads = 0;
const rzpOpen = vi.fn();
const rzpOn = vi.fn();
const Razorpay = vi.fn(function () { return { on: rzpOn, open: rzpOpen }; });

const initiateBody = () => m.post.mock.calls.find((c) => c[0] === '/payments/initiate')?.[1];
const razorpayScripts = () => document.querySelectorAll('script[src*="checkout.razorpay.com"]').length;

beforeEach(() => {
    m.post.mockReset();
    m.push.mockReset();
    m.toastError.mockReset();
    m.toastSuccess.mockReset();
    m.capture.mockReset();
    sessionStorage.clear();
    Razorpay.mockClear();
    rzpOn.mockClear();
    rzpOpen.mockClear();
    razorpayReads = 0;
    Object.defineProperty(window, 'Razorpay', {
        configurable: true,
        get: () => { razorpayReads += 1; return Razorpay; },
    });
    m.post.mockImplementation(async (url: string) => {
        if (url === '/payments/validate') return { data: { valid: true, unavailable: [] } };
        throw new Error(`unexpected post ${url}`);
    });
});

describe('useCheckout: pay at sample collection', () => {
    it('places the order without any payment screen', async () => {
        m.post.mockImplementation(async (url: string) => {
            if (url === '/payments/validate') return { data: { valid: true } };
            if (url === '/payments/initiate') {
                return { data: { bookingId: 'bk-1', amount: 1299, paymentMethod: 'PAY_ON_COLLECTION' } };
            }
            throw new Error(`unexpected post ${url}`);
        });

        const root = mount('PAY_ON_COLLECTION');
        await act(async () => seen!.handleCheckout());

        expect(initiateBody()).toMatchObject({ paymentMethod: 'PAY_ON_COLLECTION', slot_id: 'stm-7' });
        expect(m.push).toHaveBeenCalledWith('/thank-you?bookingId=bk-1');
        expect(razorpayReads).toBe(0);
        expect(Razorpay).not.toHaveBeenCalled();
        expect(razorpayScripts()).toBe(0);
        expect(m.toastSuccess).toHaveBeenCalledWith(expect.stringContaining('₹1299'), expect.anything());
        act(() => root.unmount());
    });

    it('shows the error and stays on the cart when the server has it switched off', async () => {
        m.post.mockImplementation(async (url: string) => {
            if (url === '/payments/validate') return { data: { valid: true } };
            throw Object.assign(new Error('rejected'), {
                response: { status: 400, data: { code: 'PAY_ON_COLLECTION_OFF', error: 'Pay at collection is not available right now.' } },
            });
        });

        const root = mount('PAY_ON_COLLECTION');
        await act(async () => seen!.handleCheckout());

        expect(m.toastError).toHaveBeenCalledWith('Pay at collection is not available right now.');
        expect(m.push).not.toHaveBeenCalled();
        expect(razorpayReads).toBe(0);
        expect(seen!.creatingOrder).toBe(false);
        act(() => root.unmount());
    });
});

describe('useCheckout: online', () => {
    it('creates a Razorpay order and opens the checkout', async () => {
        m.post.mockImplementation(async (url: string) => {
            if (url === '/payments/validate') return { data: { valid: true } };
            if (url === '/payments/initiate') {
                return { data: { bookingId: 'bk-2', razorpayOrderId: 'order_9', amount: 1299, keyId: 'rzp_test', paymentMethod: 'ONLINE' } };
            }
            throw new Error(`unexpected post ${url}`);
        });

        const root = mount('ONLINE');
        await act(async () => seen!.handleCheckout());

        expect(initiateBody()).toMatchObject({ paymentMethod: 'ONLINE' });
        expect(Razorpay).toHaveBeenCalledTimes(1);
        expect((Razorpay.mock.calls as unknown as unknown[][])[0][0]).toMatchObject({ order_id: 'order_9', key: 'rzp_test', amount: 1299 });
        expect(rzpOpen).toHaveBeenCalledTimes(1);
        expect(m.push).not.toHaveBeenCalled();
        act(() => root.unmount());
    });
});

// ── Idempotency key ────────────────────────────────────────────────────────────

type RzpOptions = { handler: (r: object) => Promise<void>; modal: { ondismiss: () => void } };
const PAID = { razorpay_payment_id: 'pay_1', razorpay_order_id: 'order_9', razorpay_signature: 'sig' };

/** The x-idempotency-key of every initiate sent so far, in order. */
const keysSent = () =>
    m.post.mock.calls.filter((c) => c[0] === '/payments/initiate').map((c) => (c[2] as { headers?: Record<string, string> } | undefined)?.headers?.['x-idempotency-key']);
const lastKey = () => keysSent().at(-1);
const refusal = (code: string, error = `server: ${code}`, status = 409) =>
    Object.assign(new Error(code), { response: { status, data: { code, error } } });

const ONLINE_ORDER = { bookingId: 'bk-2', razorpayOrderId: 'order_9', amount: 1299, keyId: 'rzp_test', paymentMethod: 'ONLINE' };

/** Answers validate, then initiate with `initiate` (by call number), and verify with `verify`. */
function serve(initiate: (n: number, key: string) => unknown, verify: () => unknown = () => ({ data: { status: 'confirmed' } })) {
    let n = 0;
    m.post.mockImplementation(async (url: string, _body: unknown, config?: { headers?: Record<string, string> }) => {
        if (url === '/payments/validate') return { data: { valid: true } };
        if (url === '/payments/initiate') {
            const answer = initiate(n++, config?.headers?.['x-idempotency-key'] ?? '');
            if (answer instanceof Error) throw answer;
            return answer;
        }
        if (url === '/payments/verify') {
            const answer = verify();
            if (answer instanceof Error) throw answer;
            return answer;
        }
        throw new Error(`unexpected post ${url}`);
    });
}

/** Mounts, checks out once, unmounts: one click on Pay. */
async function checkout(paymentMethod: CheckoutPaymentMethod = 'ONLINE', over: Partial<Deps> = {}) {
    const root = mount(paymentMethod, over);
    await act(async () => seen!.handleCheckout());
    act(() => root.unmount());
}

const lastRzp = () => (Razorpay.mock.calls as unknown as RzpOptions[][]).at(-1)![0];

describe('useCheckout: idempotency key', () => {
    it('sends a key the server accepts, in the header', async () => {
        serve(() => ({ data: ONLINE_ORDER }));
        await checkout();
        expect(lastKey()).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
        expect(initiateBody()).not.toHaveProperty('idempotencyKey');
    });

    it('gives the same order the same key when it is retried', async () => {
        serve((n) => (n === 0 ? new Error('Network Error') : { data: ONLINE_ORDER }));
        await checkout();
        expect(m.toastError).toHaveBeenCalledWith('Failed to initiate payment. Please try again.');
        await checkout();
        expect(keysSent()).toHaveLength(2);
        expect(keysSent()[1]).toBe(keysSent()[0]);
    });

    it('keeps the key across a reload (it lives in sessionStorage, not in the page)', async () => {
        serve(() => ({ data: ONLINE_ORDER }));
        await checkout();
        const first = lastKey();
        expect(Object.values({ ...sessionStorage })).toContain(first);
        // A reload drops every React ref and module value; only sessionStorage is left.
        vi.resetModules();
        const reloaded = await import('./useCheckout');
        function Probe() {
            seen = reloaded.useCheckout(deps('ONLINE'));
            return null;
        }
        const root = createRoot(document.createElement('div'));
        act(() => root.render(<Probe />));
        await act(async () => seen!.handleCheckout());
        act(() => root.unmount());
        expect(lastKey()).toBe(first);
    });

    const changes: [string, Partial<Deps>][] = [
        ['slot', { slots: [{ ...SLOT, stm_id: 'stm-8' }] }],
        ['slot date', { slots: [{ ...SLOT, slot_date: '2026-11-21' }] }],
        ['address', { selectedAddressId: 'addr-2' }],
        ['promo', { appliedPromo: { code: 'DOC20', discountAmount: 100 } as Deps['appliedPromo'] }],
        ['wallet', { useWallet: true }],
        ['billed person', { billingPatientId: 'pat-2' }],
        ['payment method', { paymentMethod: 'PAY_ON_COLLECTION' as CheckoutPaymentMethod }],
        ['items', { cartItems: [{ testCode: 'test_1', testName: 'CBC' }, { testCode: 'test_2', testName: 'LFT' }] }],
        ['person on an item', { cartItems: [{ testCode: 'test_1', testName: 'CBC', patientId: 'pat-2' }] }],
        ['cart', { cartId: 'cart-2' }],
    ];
    it.each(changes)('gives a changed %s a new key, and the first key when changed back', async (_, change) => {
        // An initiate that never comes back with an order keeps every key alive.
        serve(() => new Error('Network Error'));
        await checkout();
        const first = lastKey();
        await checkout('ONLINE', change);
        expect(lastKey()).not.toBe(first);
        await checkout();
        expect(lastKey()).toBe(first);
    });

    it('treats a different promo case or item order as the same order', async () => {
        serve(() => new Error('Network Error'));
        const two = [{ testCode: 'test_1', testName: 'CBC' }, { testCode: 'test_2', testName: 'LFT' }];
        await checkout('ONLINE', { cartItems: two, appliedPromo: { code: 'DOC20' } as Deps['appliedPromo'] });
        const first = lastKey();
        await checkout('ONLINE', { cartItems: [...two].reverse(), appliedPromo: { code: 'doc20' } as Deps['appliedPromo'] });
        expect(lastKey()).toBe(first);
    });

    describe('forgets the cart\'s keys once the order is placed', () => {
        async function expectFreshKeyNext(first: string | undefined) {
            serve(() => new Error('Network Error'));
            await checkout();
            expect(lastKey()).not.toBe(first);
        }

        it('pay on collection', async () => {
            serve(() => ({ data: { bookingId: 'bk-1', amount: 1299, paymentMethod: 'PAY_ON_COLLECTION' } }));
            await checkout();
            await expectFreshKeyNext(keysSent()[0]);
        });

        it('zero amount', async () => {
            serve(() => ({ data: { bookingId: 'bk-1', status: 'confirmed', amount: 0 } }));
            await checkout();
            await expectFreshKeyNext(keysSent()[0]);
        });

        it('confirmed straight away', async () => {
            serve(() => ({ data: { bookingId: 'bk-1', amount: 1299, status: 'confirmed', paymentMethod: 'ONLINE' } }));
            await checkout();
            await expectFreshKeyNext(keysSent()[0]);
        });

        it.each(['confirmed', 'already_confirmed', 'refunded_due_to_partner_error'])('verify says %s', async (status) => {
            serve(() => ({ data: ONLINE_ORDER }), () => ({ data: { status } }));
            const root = mount('ONLINE');
            await act(async () => seen!.handleCheckout());
            await act(async () => lastRzp().handler(PAID));
            act(() => root.unmount());
            expect(m.push).toHaveBeenCalledWith(expect.stringContaining('/thank-you?bookingId=bk-2'));
            await expectFreshKeyNext(keysSent()[0]);
        });
    });

    describe('keeps the key while the payment is unsettled', () => {
        async function expectSameKeyNext(first: string | undefined) {
            serve(() => ({ data: ONLINE_ORDER }));
            await checkout();
            expect(lastKey()).toBe(first);
        }

        it('the popup is dismissed', async () => {
            serve(() => ({ data: ONLINE_ORDER }));
            const root = mount('ONLINE');
            await act(async () => seen!.handleCheckout());
            act(() => lastRzp().modal.ondismiss());
            act(() => root.unmount());
            await expectSameKeyNext(keysSent()[0]);
        });

        it('the payment fails', async () => {
            serve(() => ({ data: ONLINE_ORDER }));
            const root = mount('ONLINE');
            await act(async () => seen!.handleCheckout());
            const failed = rzpOn.mock.calls.find((c) => c[0] === 'payment.failed')![1] as (r: object) => void;
            act(() => failed({ error: { description: 'Card declined' } }));
            expect(m.toastError).toHaveBeenCalledWith('Payment failed: Card declined.', expect.anything());
            act(() => lastRzp().modal.ondismiss());
            act(() => root.unmount());
            await expectSameKeyNext(keysSent()[0]);
        });

        it('verify fails', async () => {
            serve(() => ({ data: ONLINE_ORDER }), () => new Error('Network Error'));
            const root = mount('ONLINE');
            await act(async () => seen!.handleCheckout());
            await act(async () => lastRzp().handler(PAID));
            act(() => root.unmount());
            expect(m.push).toHaveBeenCalledWith('/thank-you?bookingId=bk-2&status=pending');
            await expectSameKeyNext(keysSent()[0]);
        });

        it('verify says the booking is pending', async () => {
            serve(() => ({ data: ONLINE_ORDER }), () => ({ data: { status: 'payment_received_booking_pending' } }));
            const root = mount('ONLINE');
            await act(async () => seen!.handleCheckout());
            await act(async () => lastRzp().handler(PAID));
            act(() => root.unmount());
            await expectSameKeyNext(keysSent()[0]);
        });
    });

    it.each(['IDEMPOTENCY_KEY_ENDED', 'IDEMPOTENCY_KEY_REUSED'])('retries %s exactly once with a fresh key, and recovers', async (code) => {
        serve((n) => (n === 0 ? refusal(code) : { data: ONLINE_ORDER }));
        await checkout();
        expect(keysSent()).toHaveLength(2);
        expect(keysSent()[1]).not.toBe(keysSent()[0]);
        expect(Razorpay).toHaveBeenCalledTimes(1);
        expect(m.toastError).not.toHaveBeenCalled();
        // The fresh key is now the order's key.
        await checkout();
        expect(lastKey()).toBe(keysSent()[1]);
    });

    it.each(['IDEMPOTENCY_KEY_ENDED', 'IDEMPOTENCY_KEY_REUSED'])('shows a second %s refusal without a third try', async (code) => {
        serve(() => refusal(code, 'That checkout attempt has ended. Please try again.'));
        await checkout();
        expect(keysSent()).toHaveLength(2);
        expect(m.toastError).toHaveBeenCalledWith('That checkout attempt has ended. Please try again.');
        expect(Razorpay).not.toHaveBeenCalled();
        expect(seen!.creatingOrder).toBe(false);
    });

    it('does not retry IN_PROGRESS, shows its message and keeps the key', async () => {
        serve((n) => (n === 0 ? refusal('IDEMPOTENCY_IN_PROGRESS', 'Your booking is still being set up. Please try again in a moment.') : { data: ONLINE_ORDER }));
        await checkout();
        expect(keysSent()).toHaveLength(1);
        expect(m.toastError).toHaveBeenCalledWith('Your booking is still being set up. Please try again in a moment.');
        expect(m.capture).not.toHaveBeenCalled();
        await checkout();
        expect(keysSent()[1]).toBe(keysSent()[0]);
    });

    it('reports INVALID_IDEMPOTENCY_KEY to Sentry with a generic message', async () => {
        serve(() => refusal('INVALID_IDEMPOTENCY_KEY', 'Invalid idempotency key', 400));
        await checkout();
        expect(m.capture).toHaveBeenCalledTimes(1);
        expect(m.toastError).toHaveBeenCalledWith('Failed to initiate payment. Please try again.');
        expect(m.toastError).not.toHaveBeenCalledWith('Invalid idempotency key');
        expect(keysSent()).toHaveLength(1);
    });

    it('still opens the profile dialog for PROFILE_INCOMPLETE', async () => {
        serve(() => Object.assign(new Error('profile'), { response: { status: 400, data: { code: 'PROFILE_INCOMPLETE', missingFields: { dob: true } } } }));
        const root = mount('ONLINE');
        await act(async () => seen!.handleCheckout());
        expect(seen!.profileDialogOpen).toBe(true);
        expect(seen!.missingProfileFields).toEqual({ dob: true });
        expect(m.toastError).not.toHaveBeenCalled();
        act(() => root.unmount());
    });

    it('still shows DISABLED_ITEMS from the server', async () => {
        serve(() => Object.assign(new Error('disabled'), { response: { status: 400, data: { code: 'DISABLED_ITEMS', error: 'Some tests are no longer available.' } } }));
        await checkout();
        expect(m.toastError).toHaveBeenCalledWith('Some tests are no longer available.');
    });

    it('checks out when sessionStorage is blocked', async () => {
        serve(() => ({ data: ONLINE_ORDER }));
        const spy = vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => { throw new Error('SecurityError'); });
        try {
            await checkout();
        } finally {
            spy.mockRestore();
        }
        expect(lastKey()).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
        expect(Razorpay).toHaveBeenCalledTimes(1);
    });
});

describe('useCheckout: a retry whose booking is already paid', () => {
    // The server's replay of a paid booking: a status, and no Razorpay order to pay twice.
    const replay = (status: string) => ({ data: { bookingId: 'bk-2', status, amount: 129900, currency: 'INR', idempotent: true } });

    /** Pays, verify leaves it pending (the key stays), then Pay is pressed again after a reload. */
    async function payThenRetry(status: string) {
        serve((n) => (n === 0 ? { data: ONLINE_ORDER } : replay(status)), () => ({ data: { status: 'payment_received_booking_pending' } }));
        const root = mount('ONLINE');
        await act(async () => seen!.handleCheckout());
        await act(async () => lastRzp().handler(PAID));
        act(() => root.unmount());
        expect(Razorpay).toHaveBeenCalledTimes(1);
        Razorpay.mockClear();
        razorpayReads = 0;
        m.push.mockReset();
        m.toastSuccess.mockReset();
        m.toastError.mockReset();
        await checkout();
        expect(keysSent()[1]).toBe(keysSent()[0]);
    }

    it('pending: no Razorpay, the pending thank-you page, and the key stays for the next retry', async () => {
        await payThenRetry('payment_received_booking_pending');
        expect(Razorpay).not.toHaveBeenCalled();
        expect(razorpayReads).toBe(0);
        expect(m.push).toHaveBeenCalledWith('/thank-you?bookingId=bk-2&status=pending');
        expect(m.toastSuccess).not.toHaveBeenCalled();
        expect(m.toastError).not.toHaveBeenCalled();
        expect(seen!.creatingOrder).toBe(false);
        await checkout();
        expect(lastKey()).toBe(keysSent()[0]);
    });

    it('confirmed: no Razorpay, the thank-you page, a success toast, and the key goes', async () => {
        await payThenRetry('confirmed');
        expect(Razorpay).not.toHaveBeenCalled();
        expect(razorpayReads).toBe(0);
        expect(m.push).toHaveBeenCalledWith('/thank-you?bookingId=bk-2');
        expect(m.toastSuccess).toHaveBeenCalledWith('Order placed successfully!');
        await checkout();
        expect(lastKey()).not.toBe(keysSent()[0]);
    });

    it('refunded: no Razorpay, the thank-you page, the refund toast, and the key goes', async () => {
        await payThenRetry('refunded_due_to_partner_error');
        expect(Razorpay).not.toHaveBeenCalled();
        expect(m.push).toHaveBeenCalledWith('/thank-you?bookingId=bk-2');
        expect(m.toastError).toHaveBeenCalledWith('We could not book this test with the lab, so your payment is being refunded.', { duration: 8000 });
        await checkout();
        expect(lastKey()).not.toBe(keysSent()[0]);
    });

    it('an unpaid replay (no status) still reopens the same Razorpay order', async () => {
        serve((n) => ({ data: n === 0 ? ONLINE_ORDER : { ...ONLINE_ORDER, idempotent: true } }));
        const root = mount('ONLINE');
        await act(async () => seen!.handleCheckout());
        act(() => lastRzp().modal.ondismiss());
        act(() => root.unmount());
        await checkout();
        expect(Razorpay).toHaveBeenCalledTimes(2);
        expect((Razorpay.mock.calls as unknown as { order_id: string }[][]).map((c) => c[0].order_id)).toEqual(['order_9', 'order_9']);
        expect(keysSent()[1]).toBe(keysSent()[0]);
    });
});

describe('useCheckout: a first reply with nothing to pay (wallet or promo covered it)', () => {
    // The server's first answer for a zero-amount order: placed, and finalize either confirmed it
    // with the lab or left it pending (or the lab refused it and the wallet went back).
    const zero = (status: string) => ({ data: { bookingId: 'bk-0', status, amount: 0 } });

    it('pending: the pending thank-you page, no success toast, and the key stays for a retry', async () => {
        serve(() => zero('payment_received_booking_pending'));
        await checkout();
        expect(m.push).toHaveBeenCalledWith('/thank-you?bookingId=bk-0&status=pending');
        expect(m.toastSuccess).not.toHaveBeenCalled();
        expect(m.toastError).not.toHaveBeenCalled();
        expect(Razorpay).not.toHaveBeenCalled();
        expect(seen!.creatingOrder).toBe(false);
        await checkout();
        expect(keysSent()[1]).toBe(keysSent()[0]);
    });

    it('confirmed: unchanged, the thank-you page, a success toast, and the key goes', async () => {
        serve(() => zero('confirmed'));
        await checkout();
        expect(m.push).toHaveBeenCalledWith('/thank-you?bookingId=bk-0');
        expect(m.toastSuccess).toHaveBeenCalledWith('Order placed successfully!');
        expect(Razorpay).not.toHaveBeenCalled();
        await checkout();
        expect(keysSent()[1]).not.toBe(keysSent()[0]);
    });

    it('refunded: the thank-you page with the refund toast, no success toast, and the key goes', async () => {
        serve(() => zero('refunded_due_to_partner_error'));
        await checkout();
        expect(m.push).toHaveBeenCalledWith('/thank-you?bookingId=bk-0');
        expect(m.toastSuccess).not.toHaveBeenCalled();
        expect(m.toastError).toHaveBeenCalledWith('We could not book this test with the lab, so your payment is being refunded.', { duration: 8000 });
        await checkout();
        expect(keysSent()[1]).not.toBe(keysSent()[0]);
    });
});
