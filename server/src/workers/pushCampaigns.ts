/**
 * P14 jobs: the campaign sender every minute; every 15 minutes the marketing facts refresh
 * (with new pincode cities) and the Expo receipts check for all pushes. Each job takes its own
 * Redis lock when Redis is set, so two API processes never run the same job together.
 */
import cron from 'node-cron';
import { Redis } from '@upstash/redis';
import { runCampaignSender } from '../modules/campaigns/campaigns.sender';
import { fillPincodeCities, refreshMarketingFacts } from '../modules/campaigns/campaigns.facts';
import { checkPushReceipts } from '../modules/campaigns/campaigns.receipts';
import { logAlert, logger } from '../utils/logger';

const redis = process.env.UPSTASH_REDIS_REST_URL
    ? new Redis({ url: process.env.UPSTASH_REDIS_REST_URL, token: process.env.UPSTASH_REDIS_REST_TOKEN })
    : null;

async function locked(key: string, seconds: number, job: () => Promise<void>) {
    let held = false;
    if (redis) {
        try {
            held = !!(await redis.set(key, 'locked', { nx: true, ex: seconds }));
            if (!held) return;
        } catch (err) {
            logger.error({ error: err, key }, 'push_campaign_lock_failed');
        }
    }
    try {
        await job();
    } finally {
        if (held) {
            try { await redis!.del(key); } catch { /* the lock expires on its own */ }
        }
    }
}

/** Each step runs even when an earlier one failed. Facts first, so new pincodes get a city in the same run. */
export async function runMarketingRefresh() {
    const step = async <T>(name: string, job: () => Promise<T>) => {
        try { return await job(); } catch (err) { logAlert(`push_campaign_${name}_failed`, { error: err }); return null; }
    };
    const facts = await step('facts', () => refreshMarketingFacts());
    const cities = await step('cities', () => fillPincodeCities());
    const receipts = await step('receipts', () => checkPushReceipts());
    logger.info({ facts, cities, receipts }, 'push_campaign_refresh_run');
}

export function startPushCampaigns() {
    logger.info({ sender: '* * * * *', refresh: '*/15 * * * *' }, 'push_campaigns_started');
    cron.schedule('* * * * *', () => locked('push-campaigns:sender', 55, async () => {
        try {
            const r = await runCampaignSender();
            if (r.started || r.sent || r.rateLimited) logger.info(r, 'push_campaign_sender_run');
        } catch (err) {
            logAlert('push_campaign_sender_failed', { error: err });
        }
    }));
    cron.schedule('7-59/15 * * * *', () => locked('push-campaigns:refresh', 14 * 60, async () => {
        await runMarketingRefresh();
    }));
}
