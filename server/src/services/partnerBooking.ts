import { prisma } from '../db';
import { PAY_ON_COLLECTION } from './payOnCollection';
import { HealthiansAdapter } from '../adapters/healthians';
import { normalizeGender } from '../utils/helpers';
import { logBusinessEvent } from '../utils/logger';
import { getGeodataFromPincode } from '../utils/geocoding';

const healthians = HealthiansAdapter.getInstance();

/**
 * Creates a booking with the Healthians partner API.
 * Builds patient groups from booking items, resolves zone, and submits.
 */
export async function createHealthiansBooking(booking: any, userId: string, slotId?: string) {
    const user = await prisma.user.findUnique({ where: { id: userId } });
    const address = await prisma.address.findUnique({ where: { id: booking.addressId } });

    // Ensure we have booking items
    let bookingItems = booking.items;
    if (!bookingItems) {
        // Fallback: fetch items if not passed in parent object
        bookingItems = await prisma.bookingItem.findMany({
            where: { bookingId: booking.id },
            include: { patient: true }
        });
    }

    if (!user || !address || !bookingItems || bookingItems.length === 0) {
        throw new Error('Missing required data for partner booking (User, Address, or Items)');
    }

    // Resolve coordinates — geocode from pincode if lat/long are missing
    let finalLat = address.lat;
    let finalLong = address.long;

    if (!finalLat || !finalLong) {
        const geodata = await getGeodataFromPincode(address.pincode);
        if (geodata) {
            finalLat = geodata.lat;
            finalLong = geodata.long;
            // Persist geocoded coords so future bookings don't need to re-geocode
            prisma.address.update({
                where: { id: address.id },
                data: { lat: finalLat, long: finalLong }
            }).catch(() => {}); // fire-and-forget
        }
    }

    // Final fallback only if geocoding also fails
    finalLat = finalLat || '28.6139';
    finalLong = finalLong || '77.2090';

    // Build patient groups from Immutable Booking Items
    const patientGroups = new Map<string, { patient: any, testCodes: string[], testNames: string[] }>();

    for (const item of bookingItems) {
        const key = item.patientId;
        let patientData = item.patient;
        if (!patientData) {
            patientData = await prisma.patient.findUnique({ where: { id: item.patientId } });
        }

        if (!patientData) throw new Error(`Patient data not found for BookingItem ${item.id}`);

        if (!patientGroups.has(key)) {
            patientGroups.set(key, { patient: patientData, testCodes: [], testNames: [] });
        }
        patientGroups.get(key)!.testCodes.push(item.testCode);
        patientGroups.get(key)!.testNames.push(item.testName);
    }

    // Get zone ID using resolved coordinates
    const serviceability = await healthians.checkServiceability(
        finalLat,
        finalLong,
        address.pincode
    );
    const zoneId = serviceability?.data?.zone_id;

    if (!zoneId) {
        throw new Error('Could not determine zone for address');
    }

    // Build payload
    const customersPayload: any[] = [];
    const packagesPayload: any[] = [];

    for (const [, group] of patientGroups) {
        customersPayload.push({
            customer_id: group.patient.id,
            customer_name: group.patient.name,
            relation: group.patient.relation,
            age: group.patient.age,
            gender: normalizeGender(group.patient.gender),
            contact_number: user.mobile,
            email: user.email || ''
        });
        packagesPayload.push({ deal_id: group.testCodes });
    }

    const bookingPayload = {
        customer: customersPayload,
        slot: { slot_id: booking.partnerSlotId || slotId || booking.slotTime },
        package: packagesPayload,
        customer_calling_number: user.mobile,
        billing_cust_name: booking.billingName || user.name,
        gender: normalizeGender(user.gender),
        mobile: user.mobile,
        billing_gender: normalizeGender(booking.billingGender || user.gender),
        billing_mobile: user.mobile,
        email: user.email || '',
        billing_email: user.email || '',
        state: 26,
        cityId: 23,
        sub_locality: address.line1,
        latitude: finalLat,
        longitude: finalLong,
        address: address.line1,
        zipcode: address.pincode,
        landmark: address.landmark ?? '',
        // Pay on collection: the collector takes exactly what the customer owes (whole rupees).
        payment_option: booking.paymentMethod === PAY_ON_COLLECTION ? 'cod' : 'prepaid',
        discounted_price: booking.paymentMethod === PAY_ON_COLLECTION ? Math.floor(booking.finalAmount) : booking.totalAmount,
        zone_id: zoneId,
        client_id: '',
        is_ppmc_booking: 0,
        vendor_booking_id: booking.id, // For idempotency/reconciliation
        vendor_billing_user_id: user.id
    };

    // Keep partner-call observability without logging PHI-heavy payloads.
    logBusinessEvent('partner_booking_payload_prepared', {
        bookingId: booking.id,
        userId,
        patientCount: customersPayload.length,
        packageCount: packagesPayload.length,
        zipcode: address.pincode,
    });

    const response = await healthians.createBooking(bookingPayload);
    logBusinessEvent('partner_booking_response_received', {
        bookingId: booking.id,
        userId,
        partnerBookingId: response.booking_id || response.data?.booking_id,
        partnerStatus: response.status,
    });

    if (!response.status) {
        throw new Error(response.message || 'Healthians booking failed');
    }

    const partnerBookingId = response.booking_id || response.data?.booking_id;

    if (!partnerBookingId) {
        throw new Error('Healthians booking successful but booking_id missing in response');
    }

    // Normalize response to always have booking_id at top level
    if (!response.booking_id && partnerBookingId) {
        response.booking_id = partnerBookingId;
    }

    return response;
}
