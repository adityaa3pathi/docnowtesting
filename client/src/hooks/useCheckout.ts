import { useRef, useState } from 'react';
import * as Sentry from '@sentry/nextjs';
import type { CheckoutPaymentMethod } from '@/components/cart/PaymentMethodPicker';
import api from '@/lib/api';
import { checkoutErrorCode, sendWithCheckoutKey, type OrderContents } from '@/lib/checkout/attempt';
import { cartScope, forgetCheckoutKeys, keyForCheckout } from '@/lib/checkout/browser';
import toast from 'react-hot-toast';
import { useRouter } from 'next/navigation';
import { SlotItem, AppliedPromo, Address } from '@/types/cart';

export interface CartItemBase {
    testCode: string;
    testName: string;
    patientId?: string | null;
}

interface CheckoutDeps {
    slots: SlotItem[];
    selectedTime: string;
    selectedDate: string;
    selectedAddressId: string;
    selectedAddress: Address | undefined;
    cartId: string | undefined;
    appliedPromo: AppliedPromo | null;
    useWallet: boolean;
    billingPatientId: string;
    isSlotLocked: boolean;
    cartItems: CartItemBase[];
    refreshCart: () => Promise<void>;
    paymentMethod: CheckoutPaymentMethod;
}

export function useCheckout({
    slots,
    selectedTime,
    selectedDate,
    selectedAddressId,
    selectedAddress,
    cartId,
    appliedPromo,
    useWallet,
    billingPatientId,
    isSlotLocked,
    cartItems,
    refreshCart,
    paymentMethod
}: CheckoutDeps) {
    const router = useRouter();
    const [creatingOrder, setCreatingOrder] = useState(false);
    const [profileDialogOpen, setProfileDialogOpen] = useState(false);
    const [missingProfileFields, setMissingProfileFields] = useState({});
    const [availabilityErrors, setAvailabilityErrors] = useState<Array<{ testCode: string; testName: string }>>([]);
    // True from the click until Razorpay closes: a second tap must not start a second order.
    const busy = useRef(false);
    const done = () => {
        busy.current = false;
        setCreatingOrder(false);
    };

    const handleCheckout = async () => {
        if (busy.current) return;
        if (!selectedAddressId) {
            toast.error('Please select a collection address before checkout');
            return;
        }

        if (!selectedDate || !selectedTime || !isSlotLocked) {
            toast.error('Please select and lock a collection slot before checkout');
            return;
        }

        if (cartItems && cartItems.length > 0) {
            const duplicates = cartItems.filter((item, index, self) =>
                self.findIndex(t => t.testCode === item.testCode && (t.patientId || 'self') === (item.patientId || 'self')) !== index
            );

            if (duplicates.length > 0) {
                toast.error(`"${duplicates[0].testName}" is assigned multiple times to the same person. Please assign it to different members or remove the duplicates.`, { duration: 6000 });
                return;
            }
        }

        const slot = slots.find(s => s.slot_time === selectedTime);
        const slotId = slot?.stm_id;

        if (!slotId) {
            toast.error('Invalid slot selected. Please refresh the page.');
            return;
        }

        const scope = cartScope(cartId);
        const forgetKeys = () => forgetCheckoutKeys(scope);
        let modalOpen = false;
        /**
         * Where a paid booking goes, from verify's answer or a replay's status (the server uses the
         * same words for both). Settled (confirmed, or refunded after the lab failed it): the next
         * checkout of this cart is a new order, so its keys go. Pending keeps them, so a retry gets
         * this booking back instead of a second payment.
         */
        const settlePaid = async (bookingId: string, outcome: string | undefined) => {
            const confirmed = outcome === 'confirmed' || outcome === 'already_confirmed';
            const refunded = outcome === 'refunded_due_to_partner_error';
            if (confirmed || refunded) forgetKeys();
            if (confirmed) {
                toast.success('Order placed successfully!');
            } else if (refunded) {
                toast.error('We could not book this test with the lab, so your payment is being refunded.', { duration: 8000 });
            }
            await refreshCart();
            // Anything else: payment received, the booking is still being confirmed.
            router.push(confirmed || refunded ? `/thank-you?bookingId=${bookingId}` : `/thank-you?bookingId=${bookingId}&status=pending`);
        };
        try {
            busy.current = true;
            setCreatingOrder(true);

            // ── Pre-checkout: validate test availability at location ────────
            if (cartId && selectedAddress?.pincode) {
                try {
                    const validateRes = await api.post('/payments/validate', {
                        cartId,
                        zipcode: selectedAddress.pincode,
                        lat: selectedAddress.lat,
                        long: selectedAddress.long,
                        date: selectedDate
                    });

                    if (!validateRes.data.valid && validateRes.data.unavailable?.length > 0) {
                        setCreatingOrder(false);
                        for (const item of validateRes.data.unavailable) {
                            toast.error(
                                `"${item.testName}" is not available at your location. Please remove it to proceed.`,
                                { duration: 6000 }
                            );
                        }
                        setAvailabilityErrors(validateRes.data.unavailable);
                        return;
                    }
                    // All items valid — clear any previous errors
                    setAvailabilityErrors([]);
                } catch (validateErr: any) {
                    // If validation itself errors (e.g. Healthians timeout), warn but don't block
                    console.warn('[Checkout] Availability check failed, proceeding anyway:', validateErr?.message);
                }
            }
            // ────────────────────────────────────────────────────────────────

            // One key per order: a second click, or a retry after a reload mid-payment, gets the
            // same booking back. A changed order (slot, date, address, promo, wallet, billed
            // person, payment method, items) gets a new key.
            // SlotItem types extra fields as unknown; the partner sends the date as a string.
            const slotDate = (slot.slot_date as string | undefined) || selectedDate;
            const order: OrderContents = {
                items: cartItems.map((i) => ({ testCode: i.testCode, patientId: i.patientId ?? null })),
                slotId,
                slotDate,
                addressId: selectedAddressId,
                promoCode: appliedPromo?.code,
                useWallet,
                billingPatientId,
                paymentMethod,
            };
            const initRes = await sendWithCheckoutKey(
                () => keyForCheckout(scope, order),
                forgetKeys,
                (key) => api.post('/payments/initiate', {
                    slot_id: slotId,
                    slotLabel: selectedTime,
                    slotDate,
                    addressId: selectedAddressId,
                    promoCode: appliedPromo?.code,
                    useWallet,
                    billingPatientId: billingPatientId !== 'self' ? billingPatientId : undefined,
                    paymentMethod
                }, { headers: { 'x-idempotency-key': key } }),
            );

            const { bookingId, razorpayOrderId, amount, keyId, status } = initRes.data;

            // Pay at sample collection: no payment screen, the order is placed now.
            if (initRes.data.paymentMethod === 'PAY_ON_COLLECTION') {
                forgetKeys();
                toast.success(`Order placed. Pay ₹${amount} to the sample collector at your visit.`, { duration: 6000 });
                await refreshCart();
                router.push(`/thank-you?bookingId=${bookingId}`);
                return;
            }

            // A reply with a status, or nothing to pay, is already settled; treat it as verify's
            // answer and never open checkout, which would ask for the money twice. That is a replay
            // of a paid booking (a retry after verify failed or stayed pending, or a reload between
            // paying and verify), or a first reply that needed no payment (wallet or promo covered
            // it). A zero-amount order the lab hasn't confirmed yet is pending like any other: the
            // pending page, no success toast, and the key kept so a retry gets this booking back.
            // The server cleared the cart already.
            if (status || amount === 0) {
                await settlePaid(bookingId, status);
                return;
            }

            const options = {
                key: keyId,
                amount: amount,
                currency: 'INR',
                order_id: razorpayOrderId,
                name: 'DOCNOW',
                description: 'Lab Test Booking',
                handler: async (response: any) => {
                    try {
                        setCreatingOrder(true);
                        const verifyRes = await api.post('/payments/verify', {
                            bookingId,
                            razorpay_payment_id: response.razorpay_payment_id,
                            razorpay_order_id: response.razorpay_order_id,
                            razorpay_signature: response.razorpay_signature
                        });

                        await settlePaid(bookingId, verifyRes.data.status);
                    } catch (verifyError: any) {
                        // A failed verify says nothing about the payment; the next page reads the real outcome.
                        console.error('Payment verification error:', verifyError);
                        router.push(`/thank-you?bookingId=${bookingId}&status=pending`);
                    } finally {
                        done();
                    }
                },
                prefill: { contact: '' },
                theme: { color: '#4b2192' },
                modal: {
                    ondismiss: done
                }
            };

            if (!(window as any).Razorpay) {
                await loadRazorpayScript();
            }

            const rzp = new (window as any).Razorpay(options);
            // Without this a declined card looks exactly like closing the popup. Razorpay keeps
            // the popup open so the customer can retry with another method.
            rzp.on('payment.failed', (resp: any) => {
                toast.error(`Payment failed: ${resp?.error?.description || 'please try another method'}.`, { duration: 6000 });
            });
            rzp.open();
            modalOpen = true;

        } catch (error: any) {
            console.error('Checkout Error:', error);
            const code = checkoutErrorCode(error);
            if (code === 'PROFILE_INCOMPLETE') {
                setMissingProfileFields(error.response.data.missingFields);
                setProfileDialogOpen(true);
                return;
            }
            if (code === 'INVALID_IDEMPOTENCY_KEY') {
                // We made a key the server refuses: our bug. Drop it so the next try makes a new one.
                Sentry.captureException(error);
                forgetKeys();
                toast.error('Failed to initiate payment. Please try again.');
                return;
            }
            if (code === 'IDEMPOTENCY_IN_PROGRESS') {
                // The first request is still creating its order: keep the key, so the next try
                // gets that booking instead of making a second one.
                toast.error(error.response?.data?.error || 'Your booking is still being set up. Please try again in a moment.');
                return;
            }
            // ENDED and REUSED were retried once with a fresh key already; a second refusal lands here.
            toast.error(error.response?.data?.error || 'Failed to initiate payment. Please try again.');
        } finally {
            if (!modalOpen) done();
        }
    };

    const loadRazorpayScript = (): Promise<void> => {
        return new Promise((resolve, reject) => {
            if ((window as any).Razorpay) {
                resolve();
                return;
            }
            const script = document.createElement('script');
            script.src = 'https://checkout.razorpay.com/v1/checkout.js';
            script.async = true;
            script.onload = () => resolve();
            script.onerror = () => reject(new Error('Failed to load Razorpay'));
            document.body.appendChild(script);
        });
    };

    return {
        creatingOrder,
        profileDialogOpen,
        setProfileDialogOpen,
        missingProfileFields,
        availabilityErrors,
        handleCheckout
    };
}
