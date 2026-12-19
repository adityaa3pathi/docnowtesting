/**
 * OTP send, OTP verify and password login are limited per IP and per mobile number. Runs on the
 * in-memory limiter (test/env blanks Upstash); the database is mocked, as no request here needs a
 * real account: the limits sit in front of every lookup.
 */
import express from 'express';
import type { AddressInfo } from 'net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { useTestJwtSecret } from '../test/http';

useTestJwtSecret();

vi.mock('../db', () => ({
    prisma: {
        user: { findUnique: async () => null },
        oTP: { findUnique: async () => null },
    },
}));

const { default: authRouter } = await import('./auth');
const { mobileKey } = await import('../middleware/authRateLimits');

let url = '';
let close: () => Promise<void>;

beforeAll(async () => {
    const app = express();
    app.set('trust proxy', true); // so each request can come from its own IP
    app.use(express.json());
    app.use('/auth', authRouter);
    const server = await new Promise<import('http').Server>((resolve) => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => new Promise<void>((r) => server.close(() => r()));
});
afterAll(() => close());

let ipCount = 0;
/** A fresh IP each call unless one is given. */
async function post(path: string, body: Record<string, unknown>, ip = `10.0.${Math.floor(++ipCount / 250)}.${ipCount % 250}`) {
    const res = await fetch(`${url}/auth${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
        body: JSON.stringify(body),
    });
    return res.status;
}

let phoneCount = 0;
const newPhone = () => `98${String(10_000_000 + ++phoneCount).slice(-8)}`;

describe('per mobile number, across IPs', () => {
    it('OTP sends: 5 per 15 minutes, shared by login, sign-up and forgot password', async () => {
        const mobile = newPhone();
        const flows = ['/login/send-otp', '/forgot-password/send-otp', '/login/send-otp', '/forgot-password/send-otp', '/login/send-otp'];
        for (const path of flows) expect(await post(path, { mobile })).not.toBe(429);
        expect(await post('/signup/send-otp', { mobile })).toBe(429);
        expect(await post('/login/send-otp', { mobile })).toBe(429);
        // Another number is not affected.
        expect(await post('/login/send-otp', { mobile: newPhone() })).not.toBe(429);
    });

    it('OTP checks: 10 per 15 minutes, shared by login, sign-up and password reset', async () => {
        const mobile = newPhone();
        for (let i = 0; i < 10; i++) {
            const path = i % 2 ? '/login/verify-otp' : '/forgot-password/verify-reset';
            expect(await post(path, { mobile, code: String(100000 + i), newPassword: 'abc12345' })).not.toBe(429);
        }
        expect(await post('/login/verify-otp', { mobile, code: '999999' })).toBe(429);
        expect(await post('/signup/verify', { mobile, code: '999999' })).toBe(429);
    });

    it('password sign-in: 10 per 15 minutes', async () => {
        const mobile = newPhone();
        for (let i = 0; i < 10; i++) expect(await post('/login/password', { mobile, password: `guess${i}` })).toBe(401);
        expect(await post('/login/password', { mobile, password: 'guess10' })).toBe(429);
    });

    it('the same number written differently is the same number', async () => {
        const mobile = newPhone();
        for (let i = 0; i < 10; i++) await post('/login/password', { mobile, password: 'x' });
        expect(await post('/login/password', { mobile: `+91 ${mobile}`, password: 'x' })).toBe(429);
    });
});

describe('per IP, across numbers', () => {
    it('OTP sends: 5 per 15 minutes', async () => {
        const ip = '10.9.0.1';
        for (let i = 0; i < 5; i++) expect(await post('/login/send-otp', { mobile: newPhone() }, ip)).not.toBe(429);
        expect(await post('/login/send-otp', { mobile: newPhone() }, ip)).toBe(429);
    });

    it('OTP checks: 10 per 15 minutes', async () => {
        const ip = '10.9.0.2';
        for (let i = 0; i < 10; i++) expect(await post('/login/verify-otp', { mobile: newPhone(), code: '123456' }, ip)).not.toBe(429);
        expect(await post('/login/verify-otp', { mobile: newPhone(), code: '123456' }, ip)).toBe(429);
    });

    it('password sign-in: 10 per 15 minutes', async () => {
        const ip = '10.9.0.3';
        for (let i = 0; i < 10; i++) expect(await post('/login/password', { mobile: newPhone(), password: 'x' }, ip)).toBe(401);
        expect(await post('/login/password', { mobile: newPhone(), password: 'x' }, ip)).toBe(429);
    });
});

describe('mobileKey', () => {
    const req = (mobile: unknown) => ({ body: { mobile } }) as never;
    it('reads the last 10 digits of a string or number', () => {
        expect(mobileKey(req('9876543210'))).toBe('9876543210');
        expect(mobileKey(req('+91 98765-43210'))).toBe('9876543210');
        expect(mobileKey(req(9876543210))).toBe('9876543210');
    });
    it('has no key without a full number (the route answers 400 itself)', () => {
        expect(mobileKey(req(undefined))).toBeUndefined();
        expect(mobileKey(req('12345'))).toBeUndefined();
        expect(mobileKey(req({ $ne: null }))).toBeUndefined();
        expect(mobileKey({ body: undefined } as never)).toBeUndefined();
    });
});
