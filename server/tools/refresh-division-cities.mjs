/**
 * One-off after the "Jhansi Division" fix (Address S3): cached PincodeCity rows named before the fix
 * may hold a revenue division ("Jhansi Division") as city or district. Deleting them makes the P14
 * campaign filler look those pincodes up again with the new rule (UserMarketingFacts.city follows on
 * its next run).
 *
 *   node tools/refresh-division-cities.mjs            # lists what would be cleared (no changes)
 *   node tools/refresh-division-cities.mjs --apply    # deletes those rows
 *
 * Uses DATABASE_URL. Production needs the owner's OK first.
 */
import { PrismaClient } from '@prisma/client';

const apply = process.argv.includes('--apply');
const prisma = new PrismaClient();
const where = {
    OR: [
        { city: { endsWith: ' Division', mode: 'insensitive' } },
        { district: { endsWith: ' Division', mode: 'insensitive' } },
    ],
};
try {
    const rows = await prisma.pincodeCity.findMany({ where, select: { pincode: true, city: true, district: true } });
    console.log(`${rows.length} cached pincode(s) named after a division`);
    for (const r of rows.slice(0, 50)) console.log(`  ${r.pincode}  city=${r.city ?? '-'}  district=${r.district ?? '-'}`);
    if (apply && rows.length) {
        const { count } = await prisma.pincodeCity.deleteMany({ where });
        console.log(`deleted ${count}; they are looked up again on the next campaign facts run`);
    } else if (rows.length) {
        console.log('dry run: pass --apply to delete them');
    }
} finally {
    await prisma.$disconnect();
}
