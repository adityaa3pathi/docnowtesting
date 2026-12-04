import { Response } from 'express';
import { AuthRequest } from '../../middleware/auth';
import { prisma } from '../../db';
import { getRazorpay } from '../../services/razorpay';
import { createHealthiansBooking } from '../../services/partnerBooking';
import { rollbackInitiatedBooking } from '../../services/rollback';
import { calculateDiscount, CONSULT_ONLY_PROMO, lockPromo } from '../../utils/promoHelper';
import { assertTransition } from '../../utils/paymentStateMachine';
import { tryAwardFirstOrderBonus } from '../../utils/referralService';
import { resolveOrCreateSelfPatient } from '../../utils/patientValidation';
import { finalizeBooking } from '../../services/bookingFinalization';
import { logAlert, logBusinessEvent, logger } from '../../utils/logger';
import { getCollectionFee } from '../../utils/collectionFee';
import { collectAmount, COD_PAYMENT_PREFIX, PAY_ON_COLLECTION, payOnCollectionEnabled } from '../../services/payOnCollection';
import { findReplay, isDuplicateKeyError, readIdempotencyKey, replayStatus, requestHash, type ItemRef } from '../../utils/bookingIdempotency';
import type { Booking } from '@prisma/client';

/** The reply for a booking this key already made: the same shape the first request got. */
function replayReply(existing: Booking) {
    const status = replayStatus(existing.paymentStatus);
    // A retried pay-on-collection checkout must not open Razorpay for an order with no Razorpay order.
    if (existing.paymentMethod === PAY_ON_COLLECTION) {
        return {
            bookingId: existing.id,
            paymentMethod: PAY_ON_COLLECTION,
            status: status ?? 'payment_received_booking_pending',
            amount: existing.finalAmount,
            idempotent: true,
        };
    }
    if (existing.finalAmount === 0) {
        return {
            bookingId: existing.id,
            status: status ?? 'payment_received_booking_pending',
            amount: 0,
            idempotent: true,
        };
    }
    // Paid (or past payment): say how it stands, with no Razorpay order, so no client pays it twice.
    if (status) {
        return {
            bookingId: existing.id,
            status,
            amount: existing.finalAmount * 100,
            currency: 'INR',
            idempotent: true,
        };
    }
    return {
        bookingId: existing.id,
        razorpayOrderId: existing.razorpayOrderId,
        amount: existing.finalAmount * 100,
        currency: 'INR',
        keyId: process.env.RAZORPAY_KEY_ID,
        idempotent: true,
    };
}

/**
 * POST /api/payments/initiate
 * Creates Booking + Locks Promo + Deducts Wallet + Creates Razorpay Order
 */
export const initiatePayment = async (req: AuthRequest, res: Response) => {
    const { slot_id, slotLabel, slotDate: clientSlotDate, addressId, promoCode: rawPromoCode, useWallet, billingPatientId, paymentMethod: rawMethod } = req.body;
    const payOnCollection = rawMethod === PAY_ON_COLLECTION;
    const keyRead = readIdempotencyKey(req.headers, req.body);
    if (!keyRead.ok) return res.status(keyRead.status).json(keyRead.body);
    const idempotencyKey = keyRead.key;
    const userId = req.userId!;

    // Normalize promo code
    const promoCode = rawPromoCode ? rawPromoCode.trim().toUpperCase() : undefined;

    if (!slot_id || !addressId) {
        return res.status(400).json({ error: 'Missing slot_id or addressId' });
    }
    if (rawMethod !== undefined && rawMethod !== 'ONLINE' && !payOnCollection) {
        return res.status(400).json({ error: 'Choose a payment method' });
    }
    if (payOnCollection && !payOnCollectionEnabled()) {
        return res.status(400).json({ error: 'Pay on collection is not available right now. Please pay online.', code: 'PAY_ON_COLLECTION_OFF' });
    }

    try {
        // 0. Idempotency: the same key and the same order get the booking already made.
        // What the order is: these fields, and the cart (checked against an unpaid booking's items).
        const hash = requestHash({
            slotId: slot_id,
            slotDate: clientSlotDate ?? null,
            addressId,
            promoCode: promoCode ?? null,
            useWallet: Boolean(useWallet),
            billingPatientId: billingPatientId || null,
            paymentMethod: payOnCollection ? PAY_ON_COLLECTION : 'ONLINE',
        });
        // Cart items with no person are the account holder's, as the booking records them.
        const cartItems = async (): Promise<ItemRef[]> => {
            const [cart, self] = await Promise.all([
                prisma.cart.findUnique({ where: { userId }, include: { items: { select: { testCode: true, patientId: true } } } }),
                prisma.patient.findFirst({ where: { userId, relation: 'Self' }, orderBy: { id: 'asc' }, select: { id: true } }),
            ]);
            return (cart?.items ?? []).map((i) => ({ testCode: i.testCode, patientId: i.patientId ?? self?.id ?? null }));
        };
        const replayOrConflict = async () => {
            const found = await findReplay(prisma, userId, idempotencyKey!, hash, cartItems);
            if (found.kind === 'conflict') return res.status(found.status).json(found.body);
            if (found.kind === 'replay') {
                logBusinessEvent('payment_initiate_idempotent_hit', { bookingId: found.booking.id, paymentStatus: found.booking.paymentStatus }, 'debug');
                return res.json(replayReply(found.booking));
            }
            return null;
        };
        if (idempotencyKey) {
            const answered = await replayOrConflict();
            if (answered) return answered;
        }

        // 1. Fetch Prerequisites (User, Address)
        const [user, address] = await Promise.all([
            prisma.user.findUnique({ where: { id: userId }, include: { wallet: true } }),
            prisma.address.findUnique({ where: { id: addressId } })
        ]);

        if (!user || !address) return res.status(404).json({ error: 'User or Address not found' });

        // Validate profile
        if (!user.name || !user.gender || !user.age) {
            return res.status(400).json({
                error: 'Profile incomplete',
                code: 'PROFILE_INCOMPLETE',
                missingFields: { name: !user.name, gender: !user.gender, age: !user.age }
            });
        }

        // 2. Core Calculation & Transaction (NO network calls inside tx)
        // A request with this key that raced ours and won makes this transaction fail on the
        // (userId, idempotencyKey) index; it rolled back whole (promo and wallet included).
        let raced: unknown = null;
        const created = await prisma.$transaction(async (tx) => {
            // A. Read cart inside tx — prevents TOCTOU
            const cart = await tx.cart.findUnique({
                where: { userId },
                include: { items: { include: { patient: true } } }
            });
            if (!cart || cart.items.length === 0) throw new Error('Cart is empty');

            // A2. Checkout guard: validate all cart items against internal catalog
            const testCodes = cart.items.map(i => i.testCode);
            const catalogItems = await tx.catalogItem.findMany({
                where: { partnerCode: { in: testCodes } },
                select: { partnerCode: true, isEnabled: true, name: true }
            });
            const catalogMap = new Map(catalogItems.map(c => [c.partnerCode, c]));
            const disabledItems = cart.items.filter(item => {
                const cat = catalogMap.get(item.testCode);
                return !cat || !cat.isEnabled;
            });
            if (disabledItems.length > 0) {
                throw new Error(`DISABLED_ITEMS:${JSON.stringify(disabledItems.map(i => ({ testCode: i.testCode, testName: i.testName })))}`);
            }

            // B. Calculate Base Total
            const itemsTotal = cart.items.reduce((sum, item) => sum + item.price, 0);
            const collectionFee = getCollectionFee(itemsTotal);
            const totalAmount = itemsTotal + collectionFee;
            let discountAmount = 0;
            let walletAmount = 0;
            let promoCodeId: string | null = null;

            // B. Promo Code Logic (Atomic)
            if (promoCode) {
                const promo = await tx.promoCode.findUnique({ where: { code: promoCode } });

                if (!promo || !promo.isActive) throw new Error('Invalid or inactive promo code');
                if (promo.appliesTo === 'CONSULT') throw new Error(CONSULT_ONLY_PROMO);
                if (promo.expiresAt && new Date() > promo.expiresAt) throw new Error('Promo code expired');
                if (new Date() < promo.startsAt) throw new Error('Promo code not yet active');
                if (itemsTotal < promo.minOrderValue) throw new Error(`Minimum order value of ₹${promo.minOrderValue} required`);

                // Per-user limit check, under a lock on the code so a consultation booking (or another
                // checkout) can't take the same last use at once. Lab and consultation uses count together.
                await lockPromo(tx, promo.id);
                if ((await tx.promoRedemption.count({ where: { userId, promoCodeId: promo.id } })) >= promo.maxPerUser) {
                    throw new Error('You have already used this promo code');
                }

                // Atomic Increment & Check Limit
                if (promo.maxRedemptions !== null) {
                    const result = await tx.promoCode.updateMany({
                        where: {
                            id: promo.id,
                            redeemedCount: { lt: promo.maxRedemptions }
                        },
                        data: { redeemedCount: { increment: 1 } }
                    });
                    if (result.count === 0) throw new Error('Promo usage limit reached');
                } else {
                    await tx.promoCode.update({
                        where: { id: promo.id },
                        data: { redeemedCount: { increment: 1 } }
                    });
                }

                discountAmount = calculateDiscount(promo, totalAmount);
                promoCodeId = promo.id;
            }

            // C. Wallet Logic (Atomic)
            if (useWallet && user.wallet) {
                const payableAfterDiscount = totalAmount - discountAmount;
                const walletBalance = user.wallet.balance;
                const amountToDeduct = Math.min(walletBalance, payableAfterDiscount);

                if (amountToDeduct > 0) {
                    const result = await tx.wallet.updateMany({
                        where: {
                            id: user.wallet.id,
                            balance: { gte: amountToDeduct }
                        },
                        data: { balance: { decrement: amountToDeduct } }
                    });

                    if (result.count === 0) throw new Error('Insufficient wallet balance during processing');
                    walletAmount = amountToDeduct;
                }
            }

            // D. Resolve "self" patient for items without explicit patientId
            let selfPatientId: string | null = null;
            const hasNullPatient = cart.items.some(item => !item.patientId);

            if (hasNullPatient) {
                const selfPatient = await resolveOrCreateSelfPatient(userId, tx as any);
                selfPatientId = selfPatient.id;
            }

            // E. Resolve billing name if a patient was selected
            let billingName: string | null = null;
            let billingGender: string | null = null;
            if (billingPatientId) {
                const billingPatient = await tx.patient.findUnique({ where: { id: billingPatientId } });
                if (billingPatient && billingPatient.userId === userId) {
                    billingName = billingPatient.name;
                    billingGender = billingPatient.gender;
                }
            }

            // F. Create Booking
            let finalAmount = Math.max(0, totalAmount - discountAmount - walletAmount);
            // Fully covered by wallet/promo: nothing to collect, so it stays a normal zero-amount order.
            const collectAtHome = payOnCollection && finalAmount > 0;
            if (collectAtHome) {
                const { collect, extraDiscount } = collectAmount(finalAmount);
                finalAmount = collect;
                discountAmount += extraDiscount;
            }

            const newBooking = await tx.booking.create({
                data: {
                    userId,
                    addressId,
                    addressLine: address.line1,
                    addressCity: address.city,
                    addressPincode: address.pincode,
                    addressLat: address.lat,
                    addressLong: address.long,
                    billingName,
                    billingGender,
                    status: 'PENDING',
                    paymentStatus: 'INITIATED',
                    slotDate: clientSlotDate || new Date().toISOString().split('T')[0],
                    slotTime: (slotLabel && !/^\d+$/.test(slotLabel.trim())) ? slotLabel.trim() : '',
                    partnerSlotId: slot_id,
                    totalAmount,
                    discountAmount,
                    walletAmount,
                    finalAmount,
                    promoCodeId,
                    paymentMethod: collectAtHome ? PAY_ON_COLLECTION : 'ONLINE',
                    idempotencyKey: idempotencyKey || undefined,
                    requestHash: idempotencyKey ? hash : undefined,
                    items: {
                        create: cart.items.map(item => ({
                            patientId: item.patientId || selfPatientId!,
                            testCode: item.testCode,
                            testName: item.testName,
                            price: item.price
                        }))
                    }
                },
                include: { items: { include: { patient: true } } }
            });

            // Link Promo Redemption
            if (promoCodeId) {
                await tx.promoRedemption.create({
                    data: { userId, promoCodeId, bookingId: newBooking.id }
                });
            }

            // Wallet Ledger Entry
            if (walletAmount > 0 && user.wallet) {
                const updatedWallet = await tx.wallet.findUnique({ where: { id: user.wallet.id } });
                await tx.walletLedger.create({
                    data: {
                        walletId: user.wallet.id,
                        type: 'DEBIT',
                        amount: -walletAmount,
                        balanceAfter: updatedWallet!.balance,
                        description: `Used for booking #${newBooking.id.slice(0, 8)}`,
                        referenceType: 'ORDER',
                        referenceId: newBooking.id
                    }
                });
            }

            // Zero-amount path
            if (finalAmount === 0) {
                await tx.booking.update({
                    where: { id: newBooking.id },
                    data: {
                        paymentStatus: 'PAID',
                        razorpayPaymentId: `ZERO_${newBooking.id}`,
                        paidAt: new Date()
                    }
                });
            }

            // Pay on collection goes straight to the partner booking, like a zero-amount order, but unpaid.
            if (collectAtHome) {
                await tx.booking.update({
                    where: { id: newBooking.id },
                    data: { paymentStatus: 'PAID', razorpayPaymentId: `${COD_PAYMENT_PREFIX}${newBooking.id}` },
                });
            }

            return { booking: newBooking, finalAmount, currency: 'INR', collectAtHome };
        }, {
            maxWait: 5000,
            timeout: 10000
        }).catch((txError) => {
            if (idempotencyKey && isDuplicateKeyError(txError)) {
                raced = txError;
                return null;
            }
            throw txError;
        });
        if (!created) {
            // The winner's booking is the answer.
            const answered = await replayOrConflict();
            if (answered) return answered;
            throw raced;
        }
        const { booking, finalAmount, collectAtHome } = created;

        if (collectAtHome) {
            logBusinessEvent('pay_on_collection_booking_created', { bookingId: booking.id, amount: finalAmount });
            const result = await finalizeBooking(booking.id);
            await prisma.cartItem.deleteMany({ where: { cart: { userId } } });
            // The first-order referral bonus waits until the collector reports the money taken.
            return res.json({
                bookingId: booking.id,
                paymentMethod: PAY_ON_COLLECTION,
                status: result.status === 'success' ? 'confirmed' : 'payment_received_booking_pending',
                amount: finalAmount,
            });
        }

        // OUTSIDE TRANSACTION: Razorpay order creation
        if (finalAmount > 0) {
            let razorpayOrder;
            try {
                razorpayOrder = await getRazorpay().orders.create({
                    amount: Math.round(finalAmount * 100),
                    currency: 'INR',
                    receipt: booking.id,
                    notes: { bookingId: booking.id }
                });

                await prisma.booking.update({
                    where: { id: booking.id },
                    data: { razorpayOrderId: razorpayOrder.id }
                });
            } catch (rzpError: any) {
                logAlert('razorpay_order_creation_failed', {
                    error: rzpError,
                    bookingId: booking.id,
                    amount: finalAmount,
                });
                assertTransition('INITIATED' as any, 'FAILED' as any);
                await prisma.booking.update({
                    where: { id: booking.id },
                    data: { paymentStatus: 'FAILED' }
                });
                await rollbackInitiatedBooking(booking);
                return res.status(500).json({ error: 'Payment gateway error. Please try again.' });
            }

            logBusinessEvent('payment_initiated', {
                bookingId: booking.id,
                razorpayOrderId: razorpayOrder.id,
                amount: finalAmount,
                currency: 'INR',
            });

            return res.json({
                bookingId: booking.id,
                razorpayOrderId: razorpayOrder.id,
                amount: finalAmount * 100,
                currency: 'INR',
                keyId: process.env.RAZORPAY_KEY_ID
            });
        }

        // Handle Zero Amount - Instant Confirmation
        if (finalAmount === 0) {
            logBusinessEvent('zero_amount_booking_paid', { bookingId: booking.id });
            const result = await finalizeBooking(booking.id);

            await prisma.cartItem.deleteMany({ where: { cart: { userId } } });

            if (result.status === 'success') {
                tryAwardFirstOrderBonus(userId, booking.id).catch(err =>
                    logger.warn({ error: err, bookingId: booking.id }, 'first_order_referral_bonus_failed')
                );
                return res.json({ bookingId: booking.id, status: 'confirmed', amount: 0 });
            }
            // The lab refused it and the wallet and promo went back: say so, as verify and a replay do.
            if (result.status === 'refunded_due_to_partner_error') {
                return res.json({ bookingId: booking.id, status: 'refunded_due_to_partner_error', amount: 0 });
            }
            return res.json({ bookingId: booking.id, status: 'payment_received_booking_pending', amount: 0 });
        }

        return res.status(500).json({ error: 'Unexpected flow' });

    } catch (error: any) {
        logger.error({ error, userId }, 'payment_initiate_failed');

        if (error.message?.startsWith('DISABLED_ITEMS:')) {
            const disabledItems = JSON.parse(error.message.replace('DISABLED_ITEMS:', ''));
            return res.status(400).json({
                error: 'Cart contains unavailable items. Please remove them before checkout.',
                code: 'DISABLED_ITEMS',
                disabledItems
            });
        }

        res.status(500).json({ error: error.message || 'Payment initiation failed' });
    }
};
