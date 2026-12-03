/**
 * Every-minute consultation timers: settle no-shows and close calls the doctor never ended first, then send the WhatsApp messages and
 * push notifications that are due (and P12's follow-up, medicine and refill reminders), so a doctor no-show notice can go out in the same run. Every
 * step is safe to run twice. Messages follow the consult feature flag (see runConsultTimers).
 */
import cron from 'node-cron';
import { Redis } from '@upstash/redis';
import { settleNoShows } from '../modules/consultations/consultations.noShow';
import { closeStaleCalls } from '../modules/consultations/consultations.staleCalls';
import { sendDueNotices } from '../modules/consultations/consultations.notifications';
import { sendDuePushes } from '../modules/consultations/consultations.push';
import { sendDueFollowUps } from '../modules/consultations/consultations.followUps';
import { sendDueMedicineReminders } from '../modules/consultations/consultations.medicineReminders';
import { PrismaClient } from '@prisma/client';
import { prisma } from '../db';
import { consultMessageScope } from '../services/featureFlags';
import { logAlert, logger } from '../utils/logger';

const NONE = { sent: 0, failed: 0 };

/**
 * The consult flag is read on every run, so switching it needs no restart. While it is off the two
 * state steps still run for every consultation (they send nothing, and a payment or refund must
 * never be stranded if consult is switched off after launch), but messages go only to testers and
 * super admins (both booker and doctor must be one); with neither, the message steps don't run.
 */
export async function runConsultTimers(deps: { db?: PrismaClient } = {}) {
    const db = deps.db ?? prisma;
    const noShows = await settleNoShows({ db });
    const staleCalls = await closeStaleCalls({ db });
    const gate = await consultMessageScope(db);
    const scope = gate.skip ? undefined : gate.scope;
    const notices = gate.skip ? NONE : await sendDueNotices({ db, scope });
    const pushes = gate.skip ? NONE : await sendDuePushes({ db, scope });
    const followUps = gate.skip ? NONE : await sendDueFollowUps({ db, scope });
    const medicines = gate.skip ? NONE : await sendDueMedicineReminders({ db, scope });
    if (noShows.doctors || noShows.patients || staleCalls.closed || notices.sent || notices.failed || pushes.sent || pushes.failed || followUps.sent || followUps.failed || medicines.sent || medicines.failed) {
        logger.info({ noShows, staleCalls, notices, pushes, followUps, medicines }, 'consult_timers_run');
    }
    return { noShows, staleCalls, notices, pushes, followUps, medicines };
}

const redis = process.env.UPSTASH_REDIS_REST_URL
    ? new Redis({ url: process.env.UPSTASH_REDIS_REST_URL, token: process.env.UPSTASH_REDIS_REST_TOKEN })
    : null;

export function startConsultTimers() {
    logger.info({ schedule: '* * * * *' }, 'consult_timers_started');
    cron.schedule('* * * * *', async () => {
        const lockKey = 'consult-timers:lock';
        let locked = false;
        if (redis) {
            try {
                locked = !!(await redis.set(lockKey, 'locked', { nx: true, ex: 55 }));
                if (!locked) return;
            } catch (err) {
                logger.error({ error: err }, 'consult_timers_redis_lock_failed');
            }
        }
        try {
            await runConsultTimers();
        } catch (err) {
            logAlert('consult_timers_failed', { error: err });
        } finally {
            if (locked) {
                try { await redis!.del(lockKey); } catch { /* the lock expires on its own */ }
            }
        }
    });
}
