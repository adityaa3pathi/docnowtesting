/**
 * Every-minute consultation timers: settle no-shows and close calls the doctor never ended first, then send the WhatsApp messages and
 * push notifications that are due (and P12's follow-up, medicine and refill reminders), so a doctor no-show notice can go out in the same run. Every
 * step is safe to run twice.
 */
import cron from 'node-cron';
import { Redis } from '@upstash/redis';
import { settleNoShows } from '../modules/consultations/consultations.noShow';
import { closeStaleCalls } from '../modules/consultations/consultations.staleCalls';
import { sendDueNotices } from '../modules/consultations/consultations.notifications';
import { sendDuePushes } from '../modules/consultations/consultations.push';
import { sendDueFollowUps } from '../modules/consultations/consultations.followUps';
import { sendDueMedicineReminders } from '../modules/consultations/consultations.medicineReminders';
import { logAlert, logger } from '../utils/logger';

export async function runConsultTimers() {
    const noShows = await settleNoShows();
    const staleCalls = await closeStaleCalls();
    const notices = await sendDueNotices();
    const pushes = await sendDuePushes();
    const followUps = await sendDueFollowUps();
    const medicines = await sendDueMedicineReminders();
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
