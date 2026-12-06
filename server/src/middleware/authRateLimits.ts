import type { Request } from 'express';
import { rateLimiter } from './rateLimiter';

/**
 * Limits on the sign-in routes, each counted twice: per IP (one caller trying many numbers) and per
 * mobile number (one number tried from many IPs). The per-number budgets are shared by every flow
 * (sign-up, login, forgot password), so switching flows doesn't buy more codes or more guesses.
 *
 * Each route applies the IP limiter first, so a flood from one IP stops there before it uses up the
 * number's budget. The flip side of a per-number limit: someone who knows a number can keep its
 * owner from signing in for one window. That beats letting a 6-digit code be guessed from many IPs.
 */

/** The 10-digit number a sign-in request is about; undefined when there is none (the route answers 400). */
export function mobileKey(req: Request): string | undefined {
    const raw = req.body?.mobile;
    if (typeof raw !== 'string' && typeof raw !== 'number') return undefined;
    const digits = String(raw).replace(/\D/g, '').slice(-10);
    return digits.length === 10 ? digits : undefined;
}

const perNumber = { key: mobileKey };
const FIFTEEN_MIN = 15 * 60;
const DAY = 24 * 60 * 60;

/** Sending a code (each one is a WhatsApp message we pay for). */
export const sendOtpLimits = [
    rateLimiter(5, FIFTEEN_MIN, 'auth_otp'),
    rateLimiter(5, FIFTEEN_MIN, 'auth_otp_mobile', perNumber),
    rateLimiter(15, DAY, 'auth_otp_mobile_day', perNumber),
];

/** Checking a code: login, sign-up and password reset. */
export const verifyOtpLimits = [
    rateLimiter(10, FIFTEEN_MIN, 'auth_verify_otp'),
    rateLimiter(10, FIFTEEN_MIN, 'auth_verify_mobile', perNumber),
];

/** Password sign-in. */
export const passwordLimits = [
    rateLimiter(10, FIFTEEN_MIN, 'auth_password'),
    rateLimiter(10, FIFTEEN_MIN, 'auth_password_mobile', perNumber),
];
