import { Router, Response } from 'express';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import { requireManager } from '../middleware/requireManager';
import { prisma } from '../db';
import { z } from 'zod';
import { HealthiansAdapter } from '../adapters/healthians';
import { resolveOrCreateSelfPatient, patientSchema, patientWriteData } from '../utils/patientValidation';
import { getRazorpay } from '../services/razorpay';
import { finalizeBooking } from '../services/bookingFinalization';
import { cancelGlobalBookingAsManager, cancelManagerOrder, PARTNER_CANCELABLE_STATUSES } from '../services/bookingCancellation';
import { generateReferralCode } from '../utils/referralService';
import { getClientIP } from '../utils/adminHelpers';
import { getGeodataFromPincode, getGeodataFromAddress } from '../utils/geocoding';
import { addressDetailsSchema, composeLine1 } from '../utils/addressDetails';
import { listCallbacks, updateCallbackStatus } from '../controllers/admin/callbacks';
import { listCorporateInquiries, updateCorporateInquiryStatus } from '../controllers/admin/corporateInquiries';
import { listAbandonedCarts } from '../controllers/admin/abandonedCarts';
import { exportAdminData } from '../controllers/admin/export';
import { listCatalog, updateCatalogItemFasting, updateCatalogItemPurpose } from '../controllers/admin/catalog';
import { validatePurposeImport, executePurposeImport } from '../controllers/manager/catalogPurposeBulk';

import { OTP_EXPIRY_MINS, isValidMobile, persistAndSendOtp } from '../services/otp';
import { BookingService } from '../services/booking.service';
import { validationSchemas } from '../utils/helpers';
import { sendInvoiceViaWhatsApp } from '../services/invoiceNotifications';
import { getInvoiceLinkExpiryHours } from '../services/invoiceAccess';
import { getReportLinkExpiryHours } from '../services/reportAccess';
import { sendSpecificReportViaWhatsApp } from '../services/reportNotifications';
import { sendBookingRescheduledViaWhatsApp } from '../services/bookingRescheduleNotifications';
import { sendPaymentLinkViaWhatsApp } from '../services/paymentNotifications';
import { validateManagerPrices, validateCampCustomPrice, MANAGER_PRICE_FLOOR_PERCENTAGE } from '../utils/priceValidation';


const router = Router();
const healthians = HealthiansAdapter.getInstance();
const NON_RESCHEDULABLE_STATUSES = [
    'Cancelled', 
    'Sample Collected', 
    'Sample Received at Lab',
    'Report Generated', 
    'Health Counselling Done',
    'Report Available',
    'Completed', 
    'Rescheduled',
    'Refunded',
    'Superseded'
];
const MANAGER_GLOBAL_CANCELABLE_STATUSES = new Set(['CREATED', 'SENT', 'PAYMENT_RECEIVED', 'CONFIRMED']);
const INVOICE_ELIGIBLE_BOOKING_STATUSES = new Set(['Order Booked', 'Sample Collector Assigned', 'Sample Collected', 'Report Generated', 'Completed']);
const INVOICE_ELIGIBLE_PARTNER_STATUSES = new Set(['BS002', 'BS005', 'BS007', 'BS008', 'BS015']);
const managerCancelSchema = z.object({
    remarks: z.string().trim().min(5, 'Reason for cancellation must be at least 5 characters long'),
});

function canSendInvoiceForBooking(booking: {
    paymentStatus: string;
    status: string;
    partnerBookingId?: string | null;
    partnerStatus?: string | null;
    managerOrder?: { status: string } | null;
}) {
    if (booking.paymentStatus !== 'CONFIRMED') return false;
    if (!booking.partnerBookingId) return false;
    if (booking.managerOrder?.status === 'CONFIRMED') return true;
    if (booking.partnerStatus && INVOICE_ELIGIBLE_PARTNER_STATUSES.has(booking.partnerStatus)) return true;
    return INVOICE_ELIGIBLE_BOOKING_STATUSES.has(booking.status);
}

// All manager routes require auth + MANAGER/SUPER_ADMIN role
const mgr = [authMiddleware, requireManager] as const;

// Health check — verifies MANAGER/SUPER_ADMIN access for frontend auth guard
router.get('/health', ...mgr, async (req: AuthRequest, res: Response) => {
    res.json({ ok: true, manager: req.adminName || 'Manager', role: (req as any).user?.role });
});

// ============================================
// MANAGER DASHBOARD ADMIN ENDPOINTS
// ============================================

router.get('/abandoned-carts', ...mgr, listAbandonedCarts);

router.get('/callbacks', ...mgr, listCallbacks);
router.put('/callbacks/:id/status', ...mgr, updateCallbackStatus);
router.get('/corporate-inquiries', ...mgr, listCorporateInquiries);
router.put('/corporate-inquiries/:id/status', ...mgr, updateCorporateInquiryStatus);
router.get('/export', ...mgr, exportAdminData);



// ============================================
// CATALOG (list, and edit the "What it's for" text)
// ============================================

router.get('/catalog', ...mgr, listCatalog);
router.put('/catalog/:id/purpose', ...mgr, updateCatalogItemPurpose);
router.put('/catalog/:id/fasting', ...mgr, updateCatalogItemFasting);
router.post('/catalog/import-purpose/validate', ...mgr, validatePurposeImport);
router.post('/catalog/import-purpose/execute', ...mgr, executePurposeImport);

// Price Range Preview — returns allowed price ranges for given test codes
router.get('/price-range', ...mgr, async (req: AuthRequest, res: Response) => {
    const raw = req.query.testCodes as string;
    if (!raw) return res.status(400).json({ error: 'testCodes query param required' });

    const testCodes = raw.split(',').map(s => s.trim()).filter(Boolean);
    if (testCodes.length === 0) return res.status(400).json({ error: 'No valid test codes provided' });

    try {
        const catalogItems = await prisma.catalogItem.findMany({
            where: { partnerCode: { in: testCodes } }
        });

        const result = catalogItems.map(cat => {
            const catalogPrice = Math.max(0, cat.discountedPrice ?? cat.displayPrice);
            const floorPrice = Math.round(catalogPrice * MANAGER_PRICE_FLOOR_PERCENTAGE * 100) / 100;
            return {
                testCode: cat.partnerCode,
                testName: cat.name,
                catalogPrice,
                floorPrice,
                displayPrice: cat.displayPrice,
                discountedPrice: cat.discountedPrice,
            };
        });

        res.json(result);
    } catch (error: any) {
        res.status(500).json({ error: error.message });
    }
});

// ============================================
// CATEGORY CRUD
// ============================================

/**
 * POST /api/manager/categories
 */
router.post('/categories', ...mgr, async (req: AuthRequest, res: Response) => {
    const { name, description, sortOrder } = req.body;

    if (!name) return res.status(400).json({ error: 'Category name is required' });

    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

    try {
        const category = await prisma.category.create({
            data: { name, slug, description: description || null, sortOrder: sortOrder || 0 }
        });
        res.status(201).json(category);
    } catch (error: any) {
        if (error.code === 'P2002') {
            return res.status(409).json({ error: 'Category with this name already exists' });
        }
        res.status(500).json({ error: 'Failed to create category', details: error.message });
    }
});

/**
 * GET /api/manager/categories
 */
router.get('/categories', ...mgr, async (req: AuthRequest, res: Response) => {
    try {
        const categories = await prisma.category.findMany({
            include: {
                items: {
                    include: {
                        catalogItem: { select: { id: true, name: true, partnerCode: true, isEnabled: true } }
                    },
                    orderBy: { sortOrder: 'asc' }
                }
            },
            orderBy: { sortOrder: 'asc' }
        });

        // Add item count
        const result = categories.map(cat => ({
            ...cat,
            itemCount: cat.items.length,
            enabledItemCount: cat.items.filter(i => i.catalogItem.isEnabled).length
        }));

        res.json(result);
    } catch (error: any) {
        res.status(500).json({ error: 'Failed to fetch categories', details: error.message });
    }
});

/**
 * PUT /api/manager/categories/:id
 */
router.put('/categories/:id', ...mgr, async (req: AuthRequest, res: Response) => {
    const id = req.params.id as string;
    const { name, description, sortOrder, isActive } = req.body;

    try {
        const data: any = {};
        if (name !== undefined) {
            data.name = name;
            data.slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        }
        if (description !== undefined) data.description = description;
        if (sortOrder !== undefined) data.sortOrder = sortOrder;
        if (isActive !== undefined) data.isActive = Boolean(isActive);

        const updated = await prisma.category.update({ where: { id }, data });
        res.json(updated);
    } catch (error: any) {
        if (error.code === 'P2025') return res.status(404).json({ error: 'Category not found' });
        res.status(500).json({ error: 'Failed to update category', details: error.message });
    }
});

/**
 * DELETE /api/manager/categories/:id
 */
router.delete('/categories/:id', ...mgr, async (req: AuthRequest, res: Response) => {
    const id = req.params.id as string;

    try {
        await prisma.category.delete({ where: { id } });
        res.json({ message: 'Category deleted' });
    } catch (error: any) {
        if (error.code === 'P2025') return res.status(404).json({ error: 'Category not found' });
        res.status(500).json({ error: 'Failed to delete category', details: error.message });
    }
});

// ============================================
// CATEGORY ↔ ITEM ASSIGNMENT
// ============================================

/**
 * POST /api/manager/categories/:id/items
 * Body: { itemIds: string[] }
 */
router.post('/categories/:id/items', ...mgr, async (req: AuthRequest, res: Response) => {
    const id = req.params.id as string;
    const { itemIds } = req.body;

    if (!Array.isArray(itemIds) || itemIds.length === 0) {
        return res.status(400).json({ error: 'itemIds array is required' });
    }

    try {
        const category = await prisma.category.findUnique({ where: { id } });
        if (!category) return res.status(404).json({ error: 'Category not found' });

        // Upsert to avoid duplicates
        const results = await Promise.all(
            itemIds.map(catalogItemId =>
                prisma.catalogItemCategory.upsert({
                    where: {
                        catalogItemId_categoryId: { catalogItemId, categoryId: id }
                    },
                    create: { catalogItemId, categoryId: id },
                    update: {}
                })
            )
        );

        res.json({ message: `${results.length} items assigned to category "${category.name}"` });
    } catch (error: any) {
        res.status(500).json({ error: 'Failed to assign items', details: error.message });
    }
});

/**
 * DELETE /api/manager/categories/:id/items
 * Body: { itemIds: string[] }
 */
router.delete('/categories/:id/items', ...mgr, async (req: AuthRequest, res: Response) => {
    const id = req.params.id as string;
    const { itemIds } = req.body;

    if (!Array.isArray(itemIds) || itemIds.length === 0) {
        return res.status(400).json({ error: 'itemIds array is required' });
    }

    try {
        const deleted = await prisma.catalogItemCategory.deleteMany({
            where: {
                categoryId: id,
                catalogItemId: { in: itemIds }
            }
        });

        res.json({ message: `${deleted.count} items removed from category` });
    } catch (error: any) {
        res.status(500).json({ error: 'Failed to remove items', details: error.message });
    }
});

// ============================================
// HELPERS
// ============================================



const managerUserCreateSchema = z.object({
    mobile: z.string().regex(/^\d{10}$/, 'Valid 10-digit mobile number is required'),
    name: z.string().trim().min(1, 'Name is required'),
    age: z.number().int().min(1, 'Age is required').max(150, 'Invalid age'),
    gender: z.enum(['Male', 'Female', 'Other'], { message: 'Gender must be Male, Female, or Other' }),
    email: z.string().email('Invalid email').optional().or(z.literal(''))
});

// ============================================
// MANAGER ORDER FLOW
// ============================================

// A blocked (blacklisted) customer gets no new booking from the panel either: no order, no payment
// link, no offline confirmation. Cancelling stays possible, and so does confirming a link payment the
// customer made before the block, so money is never left without a booking or a cancel.
export const CUSTOMER_BLOCKED_MESSAGE = 'This customer is blocked, so they cannot be booked. A super admin can unblock them in Users.';
const refuseBlockedCustomer = (res: Response) => res.status(403).json({ error: CUSTOMER_BLOCKED_MESSAGE, code: 'CUSTOMER_BLOCKED' });

// A. User Search
router.get('/users/search', ...mgr, async (req: AuthRequest, res: Response) => {
    const mobile = req.query.mobile as string;
    if (!mobile || typeof mobile !== 'string') return res.status(400).json({ error: 'mobile query param required' });
    try {
        const users = await prisma.user.findMany({
            // Deleted accounts keep a "deleted:<id>" placeholder, which digits can match; they are not customers.
            where: { mobile: { contains: mobile }, NOT: { mobile: { startsWith: 'deleted:' } } },
            // status lets the panel show a blocked customer as blocked instead of offering to book them.
            select: { id: true, name: true, mobile: true, status: true },
            take: 10
        });
        res.json(users);
    } catch (err: any) {
        res.status(500).json({ error: err.message });
    }
});

router.post('/users/create/send-otp', ...mgr, async (req: AuthRequest, res: Response) => {
    try {
        const parsed = managerUserCreateSchema.parse({
            ...req.body,
            age: Number(req.body?.age)
        });

        const { mobile, email } = parsed;
        if (!isValidMobile(mobile)) {
            return res.status(400).json({ error: 'Valid 10-digit mobile number is required' });
        }

        const [existingUser, existingEmail] = await Promise.all([
            prisma.user.findUnique({ where: { mobile } }),
            email ? prisma.user.findUnique({ where: { email } }) : Promise.resolve(null)
        ]);

        if (existingUser) {
            return res.status(409).json({ error: 'User with this mobile number already exists. Please search and select them.' });
        }

        if (existingEmail) {
            return res.status(409).json({ error: 'User with this email already exists.' });
        }

        await persistAndSendOtp(mobile, 'manager_create');
        res.status(200).json({ message: 'OTP sent successfully', expiry: OTP_EXPIRY_MINS });
    } catch (error: any) {
        if (error instanceof z.ZodError) {
            return res.status(400).json({ error: error.issues[0]?.message || 'Invalid user details' });
        }
        console.error('[Manager] Create user send OTP error:', error);
        res.status(500).json({ error: error.message || 'Failed to send OTP' });
    }
});

router.post('/users/create/verify', ...mgr, async (req: AuthRequest, res: Response) => {
    try {
        const { code } = req.body as { code?: string };
        if (!code) {
            return res.status(400).json({ error: 'OTP code is required' });
        }

        const parsed = managerUserCreateSchema.parse({
            ...req.body,
            age: Number(req.body?.age)
        });
        const { mobile, name, age, gender, email } = parsed;

        const otpRecord = await prisma.oTP.findUnique({ where: { identifier: mobile } });
        if (!otpRecord || new Date() > otpRecord.expiresAt || otpRecord.code !== code) {
            return res.status(400).json({ error: 'Invalid or expired OTP' });
        }

        const [existingUser, existingEmail] = await Promise.all([
            prisma.user.findUnique({ where: { mobile } }),
            email ? prisma.user.findUnique({ where: { email } }) : Promise.resolve(null)
        ]);

        if (existingUser) {
            return res.status(409).json({ error: 'User with this mobile number already exists. Please search and select them.' });
        }

        if (existingEmail) {
            return res.status(409).json({ error: 'User with this email already exists.' });
        }

        const ipAddress = getClientIP(req);
        const createdUser = await prisma.$transaction(async (tx) => {
            const user = await tx.user.create({
                data: {
                    mobile,
                    name,
                    age,
                    gender,
                    email: email || null,
                    isVerified: true,
                    role: 'USER',
                    status: 'ACTIVE',
                    referralCode: generateReferralCode(name)
                }
            });

            await tx.wallet.create({ data: { userId: user.id } });
            await tx.oTP.delete({ where: { identifier: mobile } });
            await tx.adminAuditLog.create({
                data: {
                    adminId: req.adminId!,
                    adminName: req.adminName || 'Manager',
                    action: 'USER_CREATED_BY_MANAGER',
                    entity: 'User',
                    targetId: user.id,
                    newValue: {
                        name: user.name,
                        mobile: user.mobile,
                        email: user.email,
                        role: user.role
                    },
                    ipAddress,
                    isDestructive: false
                }
            });

            return user;
        });

        res.status(201).json({
            message: 'User created successfully',
            user: {
                id: createdUser.id,
                name: createdUser.name,
                mobile: createdUser.mobile,
                email: createdUser.email
            }
        });
    } catch (error: any) {
        if (error instanceof z.ZodError) {
            return res.status(400).json({ error: error.issues[0]?.message || 'Invalid user details' });
        }
        console.error('[Manager] Create user verify error:', error);
        res.status(500).json({ error: error.message || 'Failed to create user' });
    }
});

// B. Patient CRUD
router.get('/users/:userId/patients', ...mgr, async (req: AuthRequest, res: Response) => {
    const userId = req.params.userId as string;
    try {
        const patients = await prisma.patient.findMany({
            where: { userId, relation: { notIn: ['Self', 'self'] } }
        });
        res.json(patients);
    } catch (error: any) {
        res.status(500).json({ error: error.message });
    }
});

router.post('/users/:userId/patients', ...mgr, async (req: AuthRequest, res: Response) => {
    const userId = req.params.userId as string;
    try {
        const validated = patientSchema.parse(req.body);
        const patient = await prisma.patient.create({
            data: { ...patientWriteData(validated), userId }
        });
        res.status(201).json(patient);
    } catch (error: any) {
        res.status(400).json({ error: error.errors?.[0]?.message || error.message });
    }
});

router.put('/users/:userId/patients/:id', ...mgr, async (req: AuthRequest, res: Response) => {
    const userId = req.params.userId as string;
    const id = req.params.id as string;
    try {
        const validated = patientSchema.parse(req.body);
        const patient = await prisma.patient.update({
            where: { id, userId },
            data: patientWriteData(validated)
        });
        res.json(patient);
    } catch (error: any) {
        res.status(400).json({ error: error.errors?.[0]?.message || error.message });
    }
});

// ============================================
// C. Address CRUD (for a customer, performed by manager)
// ============================================

const addressSchema = z.object({
    line1:   z.string().trim().min(1, 'Add the house or address line'),
    city:    z.string().min(1),
    pincode: z.string().regex(/^\d{6}$/, 'Pincode must be 6 digits'),
    lat:     z.string().optional(),
    long:    z.string().optional(),
});

/** line1 is built from house + street when those are sent (older readers show line1). */
function withComposedLine1(body: Record<string, unknown>, existing?: { city: string; pincode: string; house: string | null; street: string | null; formattedAddress: string | null }) {
    const parsed = addressDetailsSchema.safeParse(body);
    if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? 'Invalid address details');
    const details = parsed.data;
    if (details.house === undefined && details.street === undefined && details.formattedAddress === undefined) {
        // An edit of line1 alone: the old parts no longer describe it (see the customer route).
        const line1 = typeof body.line1 === 'string' ? body.line1.trim() : '';
        if (existing && line1) return { body, details: { ...details, house: line1, street: null, formattedAddress: null } };
        return { body, details };
    }
    const pick = <K extends 'house' | 'street' | 'formattedAddress'>(k: K) => (details[k] !== undefined ? details[k] : existing?.[k]);
    const line1 = composeLine1({
        house: pick('house'), street: pick('street'), formattedAddress: pick('formattedAddress'),
        city: (body.city as string | undefined) ?? existing?.city, pincode: (body.pincode as string | undefined) ?? existing?.pincode,
    });
    return { body: line1 ? { ...body, line1 } : body, details };
}

// List (exclude soft-deleted)
router.get('/users/:userId/addresses', ...mgr, async (req: AuthRequest, res: Response) => {
    const userId = req.params.userId as string;
    try {
        const addresses = await prisma.address.findMany({
            where: { userId, isDeleted: false }
        });
        res.json(addresses);
    } catch (error: any) {
        res.status(500).json({ error: error.message });
    }
});

// Create
router.post('/users/:userId/addresses', ...mgr, async (req: AuthRequest, res: Response) => {
    const userId = req.params.userId as string;
    try {
        const { body, details } = withComposedLine1(req.body);
        const validated = addressSchema.parse(body);
        
        // Auto-geocode if lat/long not provided
        let lat = validated.lat;
        let long = validated.long;
        if (!lat || !long) {
            const geodata = await getGeodataFromAddress(`${validated.line1}, ${validated.city} ${validated.pincode}`) 
                || await getGeodataFromPincode(validated.pincode);
            if (geodata) {
                lat = geodata.lat;
                long = geodata.long;
            }
        }
        
        const address = await prisma.address.create({
            data: { ...validated, ...details, lat: lat || null, long: long || null, userId }
        });
        res.status(201).json(address);
    } catch (error: any) {
        res.status(400).json({ error: error.errors?.[0]?.message || error.message });
    }
});

// Update
router.put('/users/:userId/addresses/:id', ...mgr, async (req: AuthRequest, res: Response) => {
    const userId = req.params.userId as string;
    const id = req.params.id as string;
    try {
        const existing = await prisma.address.findFirst({ where: { id, userId, isDeleted: false } });
        if (!existing) return res.status(404).json({ error: 'Address not found' });
        const { body, details } = withComposedLine1(req.body, existing);
        const validated = addressSchema.partial().parse(body);
        const address = await prisma.address.update({
            where: { id, userId },
            data: { ...validated, ...details }
        });
        res.json(address);
    } catch (error: any) {
        res.status(400).json({ error: error.errors?.[0]?.message || error.message });
    }
});

// Soft delete
router.delete('/users/:userId/addresses/:id', ...mgr, async (req: AuthRequest, res: Response) => {
    const userId = req.params.userId as string;
    const id = req.params.id as string;
    try {
        await prisma.address.update({
            where: { id, userId },
            data: { isDeleted: true }
        });
        res.json({ message: 'Address deleted' });
    } catch (error: any) {
        res.status(400).json({ error: error.message });
    }
});


// D. Slot Fetch
router.post('/slots', ...mgr, async (req: AuthRequest, res: Response) => {
    const { lat, long, zipcode, date, items } = req.body;
    try {
        if (!zipcode || !date || !Array.isArray(items) || items.length === 0) {
            console.log('[Manager Slots] Missing required fields:', { zipcode, date, itemsIsArray: Array.isArray(items), itemsLen: items?.length });
            return res.status(400).json({ error: 'zipcode, date, and items are required' });
        }

        let finalLat = typeof lat === 'string' ? lat : '';
        let finalLong = typeof long === 'string' ? long : '';

        if (!finalLat || !finalLong || finalLat === '0' || finalLong === '0') {
            console.log('[Manager Slots] Lat/long missing or zero, geocoding pincode:', zipcode);
            const geodata = await getGeodataFromPincode(String(zipcode));
            if (geodata) {
                finalLat = geodata.lat;
                finalLong = geodata.long;
                console.log('[Manager Slots] Geocoded:', { finalLat, finalLong });
            } else {
                console.log('[Manager Slots] Geocoding returned null for pincode:', zipcode);
            }
        }

        if (!finalLat || !finalLong || finalLat === '0' || finalLong === '0') {
            console.log('[Manager Slots] Coordinates still invalid after geocoding:', { finalLat, finalLong });
            return res.status(400).json({ error: 'Address is missing valid coordinates. Please update the address with latitude and longitude or try a different pincode.' });
        }

        console.log('[Manager Slots] Checking serviceability:', { finalLat, finalLong, zipcode });
        let serviceability = await healthians.checkServiceability(finalLat, finalLong, String(zipcode));
        console.log('[Manager Slots] Serviceability response:', JSON.stringify(serviceability).slice(0, 500));
        let zoneId = serviceability?.data?.zone_id;
        
        // Retry with full-address geocoding if initial coords fail serviceability
        if (!zoneId) {
            console.log('[Manager Slots] Initial serviceability failed, retrying with full-address geocoding');
            // Try to get address details for better geocoding
            const addressId = req.body.addressId;
            let fullAddress = '';
            if (addressId) {
                const addr = await prisma.address.findUnique({ where: { id: addressId } });
                if (addr) fullAddress = `${addr.line1}, ${addr.city} ${addr.pincode}`;
            }
            if (!fullAddress && zipcode) {
                fullAddress = String(zipcode);
            }
            
            const betterGeo = await getGeodataFromAddress(fullAddress);
            if (betterGeo) {
                console.log('[Manager Slots] Retrying with better coords:', { lat: betterGeo.lat, long: betterGeo.long });
                serviceability = await healthians.checkServiceability(betterGeo.lat, betterGeo.long, String(zipcode));
                zoneId = serviceability?.data?.zone_id;
                
                // Update the address record with better coords (fire-and-forget)
                if (zoneId && addressId) {
                    finalLat = betterGeo.lat;
                    finalLong = betterGeo.long;
                    prisma.address.update({
                        where: { id: addressId },
                        data: { lat: betterGeo.lat, long: betterGeo.long }
                    }).catch(() => {});
                }
            }
        }
        
        if (!zoneId) {
            console.log('[Manager Slots] No zone_id found after all retries');
            return res.status(400).json({ error: 'This address is not serviceable by our lab partner. Try updating the address or using a nearby pincode.' });
        }
        console.log('[Manager Slots] Zone ID:', zoneId);

        const packagesByPatient = new Map<string, string[]>();
        items.forEach((item: any) => {
            const patientKey = item.patientId || 'self';
            if (!packagesByPatient.has(patientKey)) {
                packagesByPatient.set(patientKey, []);
            }
            if (item.testCode) {
                packagesByPatient.get(patientKey)!.push(item.testCode);
            }
        });

        const packageArray = Array.from(packagesByPatient.values()).map(dealIds => ({
            deal_id: dealIds
        }));

        if (packageArray.length === 0 || packageArray.every(p => p.deal_id.length === 0)) {
            return res.status(400).json({ error: 'No valid test codes found for slot lookup' });
        }

        const testCodes = items.map((i: any) => i.testCode).filter(Boolean);
        const catalogItems = await prisma.catalogItem.findMany({
            where: { partnerCode: { in: testCodes } }
        });
        const catalogMap = new Map(catalogItems.map(item => [item.partnerCode, item]));
        const amount = testCodes.reduce((sum, code) => {
            const item = catalogMap.get(code);
            return sum + Math.max(0, item?.discountedPrice ?? item?.displayPrice ?? 0);
        }, 0);

        const response = await healthians.getSlotsByLocation({
            lat: finalLat,
            long: finalLong,
            zipcode: String(zipcode),
            zone_id: String(zoneId),
            slot_date: String(date),
            amount,
            package: packageArray,
            get_ppmc_slots: 0,
            has_female_patient: 0
        });
        const results = Array.isArray(response) ? response : (response.data || response.slots || response || []);
        res.json(results);
    } catch (error: any) {
        console.error('[Manager] Slot fetch error:', error);
        res.status(500).json({ error: error.message });
    }
});

// D2. Slot Freeze (Manager)
router.post('/slots/freeze', ...mgr, async (req: AuthRequest, res: Response) => {
    const { slot_id } = req.body;

    if (!slot_id) {
        return res.status(400).json({ error: 'Missing required slot_id' });
    }

    try {
        const vendorBillingUserId = req.userId || 'manager';
        const data = await healthians.freezeSlot(slot_id, vendorBillingUserId);
        res.json(data);
    } catch (error) {
        console.error('[Manager] Error freezing slot:', error);
        res.status(500).json({ error: 'Failed to freeze slot' });
    }
});

// E. Order Creation
router.post('/orders', ...mgr, async (req: AuthRequest, res: Response) => {
    const { userId, addressId, slotDate, slotTime, slotLabel, items, remarks } = req.body;
    const managerId = req.userId!;

    if (!userId || !addressId || !slotDate || !slotTime || !items || !items.length) {
        return res.status(400).json({ error: 'Missing required order fields' });
    }

    try {
        const customer = await prisma.user.findUnique({ where: { id: userId }, select: { status: true } });
        if (!customer) return res.status(404).json({ error: 'User not found' });
        if (customer.status === 'BLOCKED') return refuseBlockedCustomer(res);

        const address = await prisma.address.findUnique({ where: { id: addressId } });
        if (!address) return res.status(404).json({ error: 'Address not found' });

        // Validate prices (supports optional customPrice per item)
        const priceResult = await validateManagerPrices(
            items.map((i: any) => ({
                testCode: i.testCode,
                customPrice: i.customPrice !== undefined && i.customPrice !== null
                    ? Number(i.customPrice)
                    : undefined,
            }))
        );
        if (!priceResult.valid) {
            return res.status(400).json({
                error: priceResult.errors[0],
                details: priceResult.errors,
            });
        }

        const totalAmount = priceResult.totalAmount;
        const hasCustomPrice = priceResult.items.some(i => i.isCustomPrice);

        const finalItems: Array<{testCode: string, testName: string, price: number, patientId: string}> = 
            priceResult.items.map((v, idx) => ({
                testCode: v.testCode,
                testName: v.testName,
                price: v.finalPrice,
                patientId: items[idx].patientId,
            }));

        // Duplicate validation: same test + same patient = rejected
        const seen = new Set<string>();
        for (const item of finalItems) {
            const key = `${item.testCode}::${item.patientId}`;
            if (seen.has(key)) {
                return res.status(400).json({
                    error: `Duplicate: "${item.testName}" is assigned multiple times to the same patient`
                });
            }
            seen.add(key);
        }

        const result = await prisma.$transaction(async (tx) => {
            const resolvedItems: Array<any> = [];
            for (const item of finalItems) {
                let pId = item.patientId;
                if (pId === 'self') {
                    const selfPatient = await resolveOrCreateSelfPatient(userId, tx as any);
                    pId = selfPatient.id;
                }
                resolvedItems.push({ ...item, patientId: pId });
            }

            // Store human-readable label in slotTime, raw stm_id in partnerSlotId
            const readableSlotTime = (slotLabel && !/^\d+$/.test(slotLabel.trim())) ? slotLabel.trim() : '';

            // Calculate discount amount for custom-price orders
            const catalogTotal = priceResult.items.reduce((s, i) => s + i.catalogPrice, 0);
            const discountAmount = hasCustomPrice ? catalogTotal - totalAmount : 0;

            const booking = await tx.booking.create({
                data: {
                    userId,
                    addressId: address.id,
                    createdByManagerId: managerId,
                    paymentStatus: 'INITIATED',
                    status: 'Awaiting Payment',
                    finalAmount: totalAmount,
                    totalAmount: totalAmount,
                    discountAmount,
                    slotDate: slotDate.split('T')[0],
                    slotTime: readableSlotTime,
                    addressLine: address.line1,
                    addressCity: address.city,
                    addressPincode: address.pincode,
                    addressLat: address.lat || "",
                    addressLong: address.long || "",
                    partnerSlotId: slotTime,
                    items: { create: resolvedItems }
                }
            });

            const managerOrder = await tx.managerOrder.create({
                data: {
                    bookingId: booking.id,
                    managerId,
                    customerId: userId,
                    totalAmount,
                    status: 'CREATED'
                }
            });

            return { booking, managerOrder };
        });

        // Audit log for custom-price orders
        if (hasCustomPrice) {
            const catalogTotal = priceResult.items.reduce((s, i) => s + i.catalogPrice, 0);
            await prisma.adminAuditLog.create({
                data: {
                    adminId: req.adminId!,
                    adminName: req.adminName || 'Manager',
                    action: 'MANAGER_CUSTOM_PRICE_ORDER',
                    entity: 'Booking',
                    targetId: result.booking.id,
                    newValue: {
                        items: priceResult.items
                            .filter(i => i.isCustomPrice)
                            .map(i => ({
                                testCode: i.testCode,
                                testName: i.testName,
                                catalogPrice: i.catalogPrice,
                                customPrice: i.finalPrice,
                                discount: i.catalogPrice - i.finalPrice,
                            })),
                        totalCatalogPrice: catalogTotal,
                        totalCustomPrice: totalAmount,
                        totalDiscount: catalogTotal - totalAmount,
                        remarks: remarks || null,
                    },
                    ipAddress: getClientIP(req),
                    isDestructive: false,
                }
            });
        }

        res.status(201).json(result);
    } catch (error: any) {
        console.error('[Manager] Order creation error:', error);
        res.status(500).json({ error: error.message });
    }
});

// E2. Camp Order Creation
router.post('/camps/orders', ...mgr, async (req: AuthRequest, res: Response) => {
    const { userId, campId, patientId, dob, pricingTier, customPrice, remarks } = req.body;
    const managerId = req.userId!;

    if (!userId || !campId || !patientId) {
        return res.status(400).json({ error: 'Missing required fields: userId, campId, patientId' });
    }

    try {
        const isSelf = patientId === 'self';

        const [camp, user] = await Promise.all([
            prisma.camp.findUnique({
                where: { id: campId },
                include: { items: { include: { catalogItem: true } } }
            }),
            prisma.user.findUnique({ where: { id: userId } }),
        ]);

        if (user?.status === 'BLOCKED') return refuseBlockedCustomer(res);

        // Only look up patient if not 'self' — self is resolved inside tx
        const patient = isSelf ? null : await prisma.patient.findUnique({ where: { id: patientId } });

        if (!camp) return res.status(404).json({ error: 'Camp not found' });
        if (!camp.isActive) return res.status(400).json({ error: 'Camp is not active' });
        if (new Date() > camp.endDate) return res.status(400).json({ error: 'Camp has ended' });
        if (!user) return res.status(404).json({ error: 'User not found' });
        if (!isSelf && (!patient || patient.userId !== userId)) return res.status(404).json({ error: 'Patient not found or does not belong to user' });

        if (camp.items.length === 0) {
            return res.status(400).json({ error: 'Camp has no tests configured' });
        }

        const disabledItems = camp.items.filter(i => !i.catalogItem.isEnabled);
        if (disabledItems.length > 0) {
            return res.status(400).json({ error: 'Some camp tests are currently unavailable' });
        }

        const basePrice = pricingTier === 'FAMILY' ? ((camp as any).familyPrice ?? camp.price) : camp.price;

        let totalAmount = basePrice;
        let isCustomPriceUsed = false;

        // Validate custom price if provided
        if (customPrice !== undefined && customPrice !== null) {
            const priceNum = Number(customPrice);
            const validation = validateCampCustomPrice(priceNum, basePrice, camp.name);
            if (!validation.valid) {
                return res.status(400).json({ error: validation.error });
            }
            totalAmount = priceNum;
            isCustomPriceUsed = true;
        }

        const discountAmount = isCustomPriceUsed ? basePrice - totalAmount : 0;

        const result = await prisma.$transaction(async (tx) => {
            // Resolve 'self' to actual patient record
            let resolvedPatientId = patientId;
            let resolvedPatient = patient;
            if (isSelf) {
                const selfPatient = await resolveOrCreateSelfPatient(userId, tx as any);
                resolvedPatientId = selfPatient.id;
                resolvedPatient = selfPatient;
            }

            // Update patient DOB if provided and currently missing
            if (dob && resolvedPatient && !resolvedPatient.dob) {
                await tx.patient.update({
                    where: { id: resolvedPatientId },
                    data: { dob: new Date(dob) }
                });
            }

            const booking = await tx.booking.create({
                data: {
                    userId,
                    campId: camp.id,
                    createdByManagerId: managerId,
                    paymentStatus: 'INITIATED',
                    status: 'Awaiting Payment',
                    totalAmount,
                    finalAmount: totalAmount,
                    discountAmount,
                    slotDate: camp.startDate.toISOString().split('T')[0],
                    slotTime: 'Camp',
                    addressLine: camp.location,
                    addressCity: camp.city,
                    addressPincode: camp.pincode,
                    items: {
                        create: camp.items.map(item => ({
                            testCode: item.catalogItem.partnerCode,
                            testName: item.catalogItem.name,
                            price: 0,
                            patientId: resolvedPatientId,
                        }))
                    }
                }
            });

            const managerOrder = await tx.managerOrder.create({
                data: {
                    bookingId: booking.id,
                    managerId,
                    customerId: userId,
                    totalAmount,
                    status: 'CREATED'
                }
            });

            return { booking, managerOrder };
        });

        // Audit log for custom-price camp orders
        if (isCustomPriceUsed) {
            await prisma.adminAuditLog.create({
                data: {
                    adminId: req.adminId!,
                    adminName: req.adminName || 'Manager',
                    action: 'MANAGER_CUSTOM_PRICE_CAMP_ORDER',
                    entity: 'Booking',
                    targetId: result.booking.id,
                    newValue: {
                        campId: camp.id,
                        campName: camp.name,
                        pricingTier: pricingTier || 'INDIVIDUAL',
                        originalPrice: basePrice,
                        customPrice: totalAmount,
                        discount: discountAmount,
                        remarks: remarks || null,
                    },
                    ipAddress: getClientIP(req),
                    isDestructive: false,
                }
            });
        }

        res.status(201).json(result);
    } catch (error: any) {
        console.error('[Manager] Camp order creation error:', error);
        res.status(500).json({ error: error.message });
    }
});

// F. Payment Link
router.post('/orders/:id/payment-link', ...mgr, async (req: AuthRequest, res: Response) => {
    const id = req.params.id as string; 
    try {
        const order = await prisma.managerOrder.findUnique({
            where: { id },
            include: { booking: { include: { user: true } }, customer: true }
        });
        if (!order) return res.status(404).json({ error: 'Order not found' });
        if (order.customer.status === 'BLOCKED') return refuseBlockedCustomer(res);
        if (order.status !== 'CREATED' && order.status !== 'SENT') {
            return res.status(400).json({ error: 'Order already processed or failed' });
        }

        const plink = await getRazorpay().paymentLink.create({
            amount: Math.round(order.totalAmount * 100),
            currency: 'INR',
            accept_partial: false,
            description: `Payment for Booking ${order.bookingId}`,
            customer: {
                name: order.customer.name || 'Customer',
                contact: order.customer.mobile || undefined,
                email: order.customer.email || undefined
            },
            notify: { sms: true, email: !!order.customer.email },
            reminder_enable: true,
            notes: { bookingId: order.bookingId, managerOrderId: order.id }
        });

        await prisma.managerOrder.update({
            where: { id },
            data: { 
                status: 'SENT',
                razorpayLinkId: plink.id,
                razorpayLinkUrl: plink.short_url
            }
        });

        res.json({ linkId: plink.id, shortUrl: plink.short_url, status: plink.status });
    } catch (error: any) {
        console.error('[Manager] Create payment link error:', error);
        res.status(500).json({ error: error.message });
    }
});

// F2. Send Payment Link via WhatsApp
router.post('/orders/:id/send-whatsapp-link', ...mgr, async (req: AuthRequest, res: Response) => {
    const id = req.params.id as string;
    try {
        const order = await prisma.managerOrder.findUnique({
            where: { id },
            include: { customer: true }
        });
        if (!order) return res.status(404).json({ error: 'Order not found' });
        if (order.customer.status === 'BLOCKED') return refuseBlockedCustomer(res);

        if (!order.razorpayLinkUrl) {
            return res.status(400).json({ error: 'Payment link has not been generated yet. Generate the link first.' });
        }

        const delivery = await sendPaymentLinkViaWhatsApp({
            mobile: order.customer.mobile,
            customerName: order.customer.name,
            bookingId: order.bookingId,
            amount: order.totalAmount,
            paymentLink: order.razorpayLinkUrl,
        });

        await prisma.adminAuditLog.create({
            data: {
                adminId: req.adminId!,
                adminName: req.adminName || 'Manager',
                action: 'MANAGER_PAYMENT_LINK_SENT_WA',
                entity: 'ManagerOrder',
                targetId: order.id,
                newValue: {
                    mobile: order.customer.mobile,
                    bookingId: order.bookingId,
                    paymentLink: order.razorpayLinkUrl,
                    providerMessageId: delivery.id,
                    providerStatus: delivery.status,
                },
                ipAddress: getClientIP(req),
                isDestructive: false,
            }
        });

        res.json({
            success: true,
            message: 'Payment link sent via WhatsApp',
            mobile: order.customer.mobile,
            sentAt: new Date().toISOString(),
        });
    } catch (error: any) {
        console.error('[Manager] Send WhatsApp payment link error:', error);
        res.status(500).json({ error: error.message || 'Failed to send payment link via WhatsApp' });
    }
});

// G. Mark as Paid
router.post('/orders/:id/confirm-payment', ...mgr, async (req: AuthRequest, res: Response) => {
    const id = req.params.id as string;
    const { collectionMode } = req.body;
    
    if (!['RAZORPAY_LINK', 'OFFLINE_CASH', 'OFFLINE_UPI'].includes(collectionMode)) {
        return res.status(400).json({ error: 'Invalid collection mode' });
    }

    try {
        const order = await prisma.managerOrder.findUnique({
            where: { id },
            include: { booking: true, customer: { select: { status: true } } }
        });
        if (!order) return res.status(404).json({ error: 'Order not found' });
        // A link payment already received (before the block) may still be confirmed; anything else is a new booking.
        const paidBeforeBlock = collectionMode === 'RAZORPAY_LINK' && order.status === 'PAYMENT_RECEIVED';
        if (order.customer.status === 'BLOCKED' && !paidBeforeBlock) return refuseBlockedCustomer(res);

        if (collectionMode === 'RAZORPAY_LINK') {
            if (order.status !== 'PAYMENT_RECEIVED') {
                return res.status(400).json({
                    error: 'Cannot confirm Razorpay link payment: no verified payment received yet. Wait for the customer to pay via the link.',
                    code: 'PAYMENT_NOT_RECEIVED'
                });
            }
        } else {
            if (!['CREATED', 'SENT', 'PAYMENT_RECEIVED'].includes(order.status)) {
                return res.status(400).json({ error: 'Order cannot be confirmed in current state' });
            }
        }

        await prisma.$transaction(async (tx) => {
            await tx.managerOrder.update({
                where: { id },
                data: {
                    status: 'PAYMENT_CONFIRMED',
                    collectionMode: collectionMode as any,
                    confirmedAt: new Date()
                }
            });
            await tx.booking.update({
                where: { id: order.bookingId },
                data: {
                    paymentStatus: 'AUTHORIZED',
                    paidAt: order.booking.paidAt || new Date()
                }
            });
        });

        const result = await finalizeBooking(order.bookingId);

        if (result.status === 'success' || result.status === 'already_confirmed') {
            await prisma.managerOrder.update({
                where: { id },
                data: { status: 'CONFIRMED' }
            });
            await prisma.cartItem.deleteMany({ where: { cart: { userId: order.customerId } } });
            res.json({ status: 'success', managerOrder: id, bookingId: order.bookingId });
        } else {
            await prisma.managerOrder.update({
                where: { id },
                data: { status: 'BOOKING_FAILED' }
            });
            const failureError = (result as any).error || 'Payment registered, but partner booking failed.';
            res.status(400).json({ 
                error: failureError,
                details: failureError,
                bookingId: order.bookingId
            });
        }
    } catch (error: any) {
        console.error('[Manager] Confirm payment error:', error);
        res.status(500).json({ error: error.message });
    }
});

// H. List Orders
router.post('/orders/:id/cancel', ...mgr, async (req: AuthRequest, res: Response) => {
    const id = req.params.id as string;
    const parsed = managerCancelSchema.safeParse(req.body);

    if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Reason is required' });
    }

    try {
        const result = await cancelManagerOrder({
            managerOrderId: id,
            managerId: req.userId!,
            adminId: req.adminId!,
            adminName: req.adminName || 'Manager',
            ipAddress: getClientIP(req),
            remarks: parsed.data.remarks,
        });
        res.json(result);
    } catch (error: any) {
        console.error('[Manager] Cancel order error:', error);

        const message = error.message || 'Failed to cancel order';
        if (message.includes('not found') || message.includes('access denied')) {
            return res.status(404).json({ error: message });
        }
        if (
            message.includes('already cancelled') ||
            message.includes('Cancellation not allowed') ||
            message.includes('cannot be cancelled') ||
            message.includes('no longer available') ||
            message.includes('contact support') ||
            message.includes('Partner Booking ID is missing') ||
            message.includes('No active customers found')
        ) {
            return res.status(400).json({ error: message, details: error.details });
        }

        res.status(500).json({ error: message, details: error.details });
    }
});

router.get('/bookings', ...mgr, async (req: AuthRequest, res: Response) => {
    try {
        const page = parseInt(req.query.page as string) || 1;
        const limit = parseInt(req.query.limit as string) || 20;
        const search = (req.query.search as string) || '';
        const status = req.query.status as string;
        const dateFrom = req.query.dateFrom as string;
        const dateTo = req.query.dateTo as string;

        const where: any = {};

        if (status && status !== 'All') {
            if (status === 'Pending') {
                where.paymentStatus = { in: ['INITIATED', 'EXPIRED'] };
            } else {
                where.status = status;
            }
        }

        if (dateFrom || dateTo) {
            where.createdAt = {};
            if (dateFrom) {
                where.createdAt.gte = new Date(`${dateFrom}T00:00:00.000Z`);
            }
            if (dateTo) {
                const end = new Date(`${dateTo}T00:00:00.000Z`);
                end.setUTCDate(end.getUTCDate() + 1);
                where.createdAt.lt = end;
            }
        }

        if (search) {
            where.OR = [
                { id: { contains: search, mode: 'insensitive' } },
                { partnerBookingId: { contains: search, mode: 'insensitive' } },
                { user: { name: { contains: search, mode: 'insensitive' } } },
                { user: { mobile: { contains: search } } },
                { items: { some: { patient: { name: { contains: search, mode: 'insensitive' } } } } },
                { items: { some: { testName: { contains: search, mode: 'insensitive' } } } },
            ];
        }

        const [orders, total] = await Promise.all([
            prisma.booking.findMany({
                where,
                skip: (page - 1) * limit,
                take: limit,
                orderBy: { createdAt: 'desc' },
                include: {
                    user: { select: { id: true, name: true, mobile: true, email: true } },
                    address: { select: { id: true, line1: true, city: true, pincode: true } },
                    managerOrder: { select: { id: true, status: true, managerId: true } },
                    items: {
                        include: {
                            patient: { select: { name: true, relation: true, gender: true, age: true } }
                        }
                    },
                    reports: {
                        select: {
                            id: true,
                            fetchStatus: true,
                            generatedAt: true,
                        },
                        orderBy: { generatedAt: 'desc' },
                        take: 1,
                    },
                    _count: {
                        select: {
                            reports: true,
                        }
                    }
                }
            }),
            prisma.booking.count({ where }),
        ]);

        const orderIds = orders.map((order) => order.id);
        const invoiceAuditLogs = orderIds.length > 0
            ? await prisma.adminAuditLog.findMany({
                where: {
                    action: 'MANAGER_INVOICE_SENT',
                    entity: 'Booking',
                    targetId: { in: orderIds },
                },
                orderBy: { createdAt: 'desc' },
            })
            : [];
        const invoiceAuditByBookingId = new Map<string, Date>();
        invoiceAuditLogs.forEach((log) => {
            if (log.targetId && !invoiceAuditByBookingId.has(log.targetId)) {
                invoiceAuditByBookingId.set(log.targetId, log.createdAt);
            }
        });
        const reportAuditLogs = orderIds.length > 0
            ? await prisma.adminAuditLog.findMany({
                where: {
                    action: 'MANAGER_REPORT_SENT',
                    entity: 'Booking',
                    targetId: { in: orderIds },
                },
                orderBy: { createdAt: 'desc' },
            })
            : [];
        const reportAuditByBookingId = new Map<string, Date>();
        reportAuditLogs.forEach((log) => {
            if (log.targetId && !reportAuditByBookingId.has(log.targetId)) {
                reportAuditByBookingId.set(log.targetId, log.createdAt);
            }
        });

        // Fetch reschedule info for rescheduled bookings
        const rescheduledOrderIds = orders
            .filter(o => o.status === 'Rescheduled' && o.rescheduledToId)
            .map(o => o.rescheduledToId!);
        const newBookingsMap = new Map<string, { slotDate: string, slotTime: string }>();
        if (rescheduledOrderIds.length > 0) {
            const newBookings = await prisma.booking.findMany({
                where: { id: { in: rescheduledOrderIds } },
                select: { id: true, slotDate: true, slotTime: true }
            });
            newBookings.forEach(b => newBookingsMap.set(b.id, { slotDate: b.slotDate, slotTime: b.slotTime }));
        }

        const rescheduleAuditLogs = orderIds.length > 0
            ? await prisma.adminAuditLog.findMany({
                where: {
                    action: 'MANAGER_BOOKING_RESCHEDULED',
                    entity: 'Booking',
                    targetId: { in: orderIds },
                },
                orderBy: { createdAt: 'desc' },
            })
            : [];
        const rescheduleAuditByBookingId = new Map<string, { by: string, at: Date }>();
        rescheduleAuditLogs.forEach((log) => {
            if (log.targetId && !rescheduleAuditByBookingId.has(log.targetId)) {
                rescheduleAuditByBookingId.set(log.targetId, {
                    by: log.adminName || 'Manager',
                    at: log.createdAt
                });
            }
        });

        res.json({
            orders: orders.map((order) => {
                const latestReport = order.reports[0] || null;
                const isPartnerCancelable = !order.partnerStatus || PARTNER_CANCELABLE_STATUSES.has(order.partnerStatus);
                const isBookingStatusCancelable = !NON_RESCHEDULABLE_STATUSES.includes(order.status) &&
                      order.status !== 'Cancelled' &&
                      order.paymentStatus !== 'CANCELLED' &&
                      order.paymentStatus !== 'REFUNDED';
                
                const canCancel = order.managerOrder
                    ? MANAGER_GLOBAL_CANCELABLE_STATUSES.has(order.managerOrder.status) && isPartnerCancelable && isBookingStatusCancelable
                    : isBookingStatusCancelable && isPartnerCancelable;
                const canReschedule = Boolean(order.partnerBookingId) && !NON_RESCHEDULABLE_STATUSES.includes(order.status);
                const canSendInvoice = canSendInvoiceForBooking(order);
                const invoiceSentAt = invoiceAuditByBookingId.get(order.id) || null;
                const canSendReport = Boolean(latestReport?.id);
                const reportSentAt = reportAuditByBookingId.get(order.id) || null;

                // Build reschedule info if applicable
                let rescheduleInfo = null;
                if (order.status === 'Rescheduled' && order.rescheduledToId) {
                    const newSlot = newBookingsMap.get(order.rescheduledToId);
                    const audit = rescheduleAuditByBookingId.get(order.id);
                    rescheduleInfo = {
                        newBookingId: order.rescheduledToId,
                        newSlotDate: newSlot?.slotDate || null,
                        newSlotTime: newSlot?.slotTime || null,
                        rescheduledBy: audit?.by || 'User',
                        rescheduledAt: audit?.at || null,
                    };
                }

                return {
                    id: order.id,
                    partnerBookingId: order.partnerBookingId,
                    date: order.createdAt,
                    createdAt: order.createdAt,
                    slotDate: order.slotDate,
                    slotTime: order.slotTime,
                    amount: order.totalAmount,
                    status: order.status,
                    paymentStatus: order.paymentStatus,
                    user: order.user,
                    address: order.address,
                    managerOrder: order.managerOrder,
                    patient: order.items[0]?.patient || null,
                    testNames: order.items.map((item) => item.testName),
                    reportCount: order._count.reports,
                    latestReportId: latestReport?.id || null,
                    latestReportStatus: latestReport?.fetchStatus || null,
                    canCancel,
                    canReschedule,
                    canSendInvoice,
                    invoiceSentAt,
                    canSendReport,
                    reportSentAt,
                    rescheduledToId: order.rescheduledToId,
                    rescheduleInfo,
                    partnerError: order.partnerError,
                };
            }),
            pagination: { page, limit, total, totalPages: Math.ceil(total / limit) }
        });
    } catch (error) {
        console.error('[Manager] Error fetching global bookings:', error);
        res.status(500).json({ error: 'Failed to fetch bookings' });
    }
});

router.get('/bookings/:id/reports', ...mgr, async (req: AuthRequest, res: Response) => {
    try {
        const bookingId = req.params.id as string;

        const booking = await prisma.booking.findUnique({
            where: { id: bookingId },
            select: { id: true },
        });

        if (!booking) {
            return res.status(404).json({ error: 'Booking not found' });
        }

        const reports = await prisma.report.findMany({
            where: { bookingId },
            select: {
                id: true,
                isFullReport: true,
                fetchStatus: true,
                verifiedAt: true,
                fileSize: true,
                generatedAt: true,
                vendorCustomerId: true,
            },
            orderBy: { generatedAt: 'desc' },
        });

        res.json({ reports });
    } catch (error) {
        console.error('[Manager] Error fetching booking reports:', error);
        res.status(500).json({ error: 'Failed to fetch reports' });
    }
});

router.post('/bookings/:id/send-invoice', ...mgr, async (req: AuthRequest, res: Response) => {
    try {
        const bookingId = req.params.id as string;

        const booking = await prisma.booking.findUnique({
            where: { id: bookingId },
            include: {
                user: {
                    select: { id: true, name: true, mobile: true }
                },
                managerOrder: {
                    select: { status: true }
                }
            }
        });

        if (!booking) {
            return res.status(404).json({ error: 'Booking not found' });
        }

        if (!canSendInvoiceForBooking(booking)) {
            return res.status(400).json({ error: 'Invoice can be sent only after payment is confirmed and the booking is successfully placed.' });
        }

        const invoiceLabel = booking.partnerBookingId || booking.id.slice(0, 8).toUpperCase();
        const delivery = await sendInvoiceViaWhatsApp({
            bookingId: booking.id,
            mobile: booking.user.mobile,
            customerName: booking.user.name,
            invoiceLabel,
        });

        await prisma.adminAuditLog.create({
            data: {
                adminId: req.adminId!,
                adminName: req.adminName || 'Manager',
                action: 'MANAGER_INVOICE_SENT',
                entity: 'Booking',
                targetId: booking.id,
                newValue: {
                    mobile: booking.user.mobile,
                    invoiceLabel,
                    providerMessageId: delivery.id,
                    providerStatus: delivery.status,
                    invoiceLink: delivery.invoiceLink,
                    linkExpiryHours: getInvoiceLinkExpiryHours(),
                },
                ipAddress: getClientIP(req),
                isDestructive: false,
            }
        });

        res.json({
            success: true,
            message: 'Invoice sent successfully',
            mobile: booking.user.mobile,
            sentAt: new Date().toISOString(),
        });
    } catch (error: any) {
        console.error('[Manager] Send invoice error:', error);
        res.status(500).json({ error: error.message || 'Failed to send invoice' });
    }
});

router.post('/bookings/:id/send-report', ...mgr, async (req: AuthRequest, res: Response) => {
    try {
        const bookingId = req.params.id as string;

        const booking = await prisma.booking.findUnique({
            where: { id: bookingId },
            include: {
                user: {
                    select: { id: true, name: true, mobile: true }
                },
                items: {
                    select: {
                        testName: true,
                        patient: { select: { name: true } },
                    }
                },
                reports: {
                    where: {
                        OR: [
                            { fetchStatus: 'STORED' },
                            { storageKey: { not: null } },
                            { sourceUrl: { not: '' } },
                        ],
                    },
                    orderBy: { generatedAt: 'desc' },
                    take: 1,
                }
            }
        });

        if (!booking) {
            return res.status(404).json({ error: 'Booking not found' });
        }
        const bookingData = booking as typeof booking & {
            reports: Array<{ id: string }>;
            items: Array<{ testName: string; patient: { name: string } }>;
            user: { mobile: string; name: string | null };
        };

        const report = bookingData.reports[0];
        if (!report) {
            return res.status(400).json({ error: 'No downloadable report is available for this booking yet.' });
        }

        // Collect unique patient names
        const patientNames = [...new Set(bookingData.items.map((item) => item.patient?.name).filter(Boolean))];
        const patientLabel = patientNames.length === 0
            ? (bookingData.user.name || 'Customer')
            : patientNames.join(', ');

        const itemNames = bookingData.items.map((item) => item.testName).filter(Boolean);
        const reportLabel =
            itemNames.length === 0
                ? `Booking ${bookingData.id.slice(0, 8)} report`
                : itemNames.length === 1
                    ? itemNames[0]
                    : `${itemNames[0]} + ${itemNames.length - 1} more test${itemNames.length - 1 > 1 ? 's' : ''}`;

        const delivery = await sendSpecificReportViaWhatsApp({
            mobile: bookingData.user.mobile,
            customerName: patientLabel,
            reportLabel,
            reportId: report.id,
        });

        await prisma.adminAuditLog.create({
            data: {
                adminId: req.adminId!,
                adminName: req.adminName || 'Manager',
                action: 'MANAGER_REPORT_SENT',
                entity: 'Booking',
                targetId: bookingData.id,
                newValue: {
                    mobile: bookingData.user.mobile,
                    reportId: report.id,
                    reportLabel,
                    providerMessageId: delivery.id,
                    providerStatus: delivery.status,
                    reportLink: delivery.reportLink,
                    linkExpiryHours: getReportLinkExpiryHours(),
                },
                ipAddress: getClientIP(req),
                isDestructive: false,
            }
        });

        res.json({
            success: true,
            message: 'Report sent successfully',
            mobile: bookingData.user.mobile,
            sentAt: new Date().toISOString(),
        });
    } catch (error: any) {
        console.error('[Manager] Send report error:', error);
        res.status(500).json({ error: error.message || 'Failed to send report' });
    }
});

router.get('/bookings/:id/reschedulable-slots', ...mgr, async (req: AuthRequest, res: Response) => {
    try {
        const bookingId = req.params.id as string;
        const date = req.query.date as string || new Date().toISOString().split('T')[0];
        const selectedAddressId = (req.query.addressId as string) || null;

        const booking = await prisma.booking.findUnique({
            where: { id: bookingId },
            include: { items: true, address: true, user: { select: { id: true } } }
        });

        if (!booking) {
            return res.status(404).json({ error: 'Booking not found' });
        }

        const fallbackAddress = !booking.address && selectedAddressId
            ? await prisma.address.findFirst({
                where: {
                    id: selectedAddressId,
                    userId: booking.userId,
                }
            })
            : null;
        const address = booking.address ?? fallbackAddress;

        if (!address) {
            const addresses = await prisma.address.findMany({
                where: { userId: booking.userId },
                select: { id: true, line1: true, city: true, pincode: true },
                orderBy: { id: 'desc' },
            });

            return res.status(400).json({
                error: 'Booking address is missing. Please select an address to continue.',
                code: 'ADDRESS_REQUIRED',
                addresses,
            });
        }

        const zoneId = await BookingService.getZoneId(
            address.lat || '28.6139',
            address.long || '77.2090',
            address.pincode
        );

        if (!zoneId) {
            return res.status(400).json({ error: 'Could not determine zone_id for rescheduling' });
        }

        const patientGroups = new Map<string, string[]>();
        booking.items.forEach((item: any) => {
            if (!patientGroups.has(item.patientId)) {
                patientGroups.set(item.patientId, []);
            }
            patientGroups.get(item.patientId)!.push(item.testCode);
        });

        const packagesPayload = Array.from(patientGroups.values()).map((testCodes) => ({
            deal_id: testCodes
        }));

        const slotsResponse = await healthians.getSlotsByLocation({
            lat: address.lat || '28.6139',
            long: address.long || '77.2090',
            zipcode: address.pincode,
            zone_id: zoneId.toString(),
            slot_date: date,
            amount: booking.totalAmount,
            package: packagesPayload
        });

        res.json(slotsResponse);
    } catch (error) {
        console.error('[Manager] Fetch reschedulable slots error:', error);
        res.status(500).json({ error: 'Failed to fetch available slots for rescheduling' });
    }
});

router.post('/bookings/:id/reschedule', ...mgr, async (req: AuthRequest, res: Response) => {
    try {
        const bookingId = req.params.id as string;
        const { slot_id, slotDate, slotTime, reschedule_reason, addressId } = req.body;

        const parse = validationSchemas.rescheduleBooking.safeParse({ slot_id, slotDate, slotTime, reschedule_reason });
        if (!parse.success) {
            return res.status(400).json({ error: parse.error.issues[0].message });
        }

        const booking = await prisma.booking.findUnique({
            where: { id: bookingId },
            include: { items: true, address: true }
        });

        if (!booking) {
            return res.status(404).json({ error: 'Booking not found' });
        }

        if (NON_RESCHEDULABLE_STATUSES.includes(booking.status)) {
            return res.status(400).json({ error: `Booking cannot be rescheduled in current status: ${booking.status}` });
        }

        if (!booking.partnerBookingId) {
            return res.status(400).json({ error: 'Partner booking ID not found' });
        }

        const fallbackAddress = !booking.address && addressId
            ? await prisma.address.findFirst({
                where: { id: addressId, userId: booking.userId }
            })
            : null;
        const address = booking.address ?? fallbackAddress;

        if (!address) {
            return res.status(400).json({ error: 'Booking address is missing. Please select an address first.' });
        }

        const { customers } = await BookingService.getHealthiansCustomers(booking.partnerBookingId);
        if (customers.length === 0) {
            return res.status(400).json({ error: 'No customers found for this booking' });
        }

        const response = await healthians.rescheduleBooking({
            booking_id: booking.partnerBookingId,
            slot: { slot_id: String(slot_id) },
            customers: customers.map((customer: any) => ({
                vendor_customer_id: String(customer.vendor_customer_id)
            })),
            reschedule_reason,
        });

        if (!(response.status && response.data?.new_booking_id)) {
            return res.status(400).json({ error: response.message || 'Failed to reschedule on partner platform' });
        }

        const newPartnerBookingId = response.data.new_booking_id;

        const result = await prisma.$transaction(async (tx) => {
            const newBooking = await tx.booking.create({
                data: {
                    userId: booking.userId,
                    addressId: address.id,
                    addressLine: booking.addressLine || address.line1,
                    addressCity: booking.addressCity || address.city,
                    addressPincode: booking.addressPincode || address.pincode,
                    addressLat: booking.addressLat || address.lat,
                    addressLong: booking.addressLong || address.long,
                    partnerBookingId: newPartnerBookingId.toString(),
                    status: 'Order Booked',
                    slotDate,
                    slotTime,
                    totalAmount: booking.totalAmount,
                    paymentStatus: booking.paymentStatus,
                    razorpayOrderId: booking.razorpayOrderId,
                    razorpayPaymentId: booking.razorpayPaymentId,
                    paidAt: booking.paidAt,
                    items: {
                        create: booking.items.map((item) => ({
                            testCode: item.testCode,
                            testName: item.testName,
                            price: item.price,
                            patientId: item.patientId
                        }))
                    }
                }
            });

            await tx.booking.update({
                where: { id: bookingId },
                data: { status: 'Rescheduled', rescheduledToId: newBooking.id }
            });

            await tx.adminAuditLog.create({
                data: {
                    adminId: req.adminId!,
                    adminName: req.adminName || 'Manager',
                    action: 'MANAGER_BOOKING_RESCHEDULED',
                    entity: 'Booking',
                    targetId: bookingId,
                    oldValue: {
                        slotDate: booking.slotDate,
                        slotTime: booking.slotTime,
                        partnerBookingId: booking.partnerBookingId,
                    },
                    newValue: {
                        slotDate,
                        slotTime,
                        partnerBookingId: String(newPartnerBookingId),
                        newBookingId: newBooking.id,
                        reason: reschedule_reason,
                    },
                    ipAddress: getClientIP(req),
                    isDestructive: false,
                }
            });

            return newBooking;
        });

        res.json({
            success: true,
            message: 'Booking rescheduled successfully',
            new_booking_id: result.id
        });

        // Fire-and-forget WhatsApp notification
        sendBookingRescheduledViaWhatsApp(result.id).catch((err) =>
            console.error('[RescheduleNotification] Failed to send WhatsApp:', err?.message || err)
        );
    } catch (error: any) {
        console.error('[Manager] Reschedule error:', error);
        res.status(500).json({
            error: error.response?.data?.message || error.message || 'Internal server error while rescheduling',
            details: error.response?.data,
        });
    }
});

router.post('/bookings/:id/cancel', ...mgr, async (req: AuthRequest, res: Response) => {
    const id = req.params.id as string;
    const parsed = managerCancelSchema.safeParse(req.body);

    if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Reason is required' });
    }

    try {
        const result = await cancelGlobalBookingAsManager({
            bookingId: id,
            managerId: req.userId!,
            adminId: req.adminId!,
            adminName: req.adminName || 'Manager',
            ipAddress: getClientIP(req),
            remarks: parsed.data.remarks,
        });
        res.json(result);
    } catch (error: any) {
        console.error('[Manager] Cancel booking error:', error);

        const message = error.message || 'Failed to cancel booking';
        if (message.includes('not found')) {
            return res.status(404).json({ error: message });
        }
        if (
            message.includes('already cancelled') ||
            message.includes('Cancellation not allowed') ||
            message.includes('cannot be cancelled') ||
            message.includes('no longer available') ||
            message.includes('contact support') ||
            message.includes('Partner Booking ID is missing') ||
            message.includes('No active customers found')
        ) {
            return res.status(400).json({ error: message, details: error.details });
        }

        res.status(500).json({ error: message, details: error.details });
    }
});

router.get('/orders', ...mgr, async (req: AuthRequest, res: Response) => {
    const { status, page = '1', limit = '50' } = req.query;
    try {
        const orders = await prisma.managerOrder.findMany({
            where: {
                managerId: req.userId,
                ...(status ? { status: status as any } : {})
            },
            include: {
                booking: {
                    select: {
                        status: true,
                        paymentStatus: true,
                        partnerBookingId: true,
                        partnerStatus: true,
                        reports: {
                            where: {
                                OR: [
                                    { fetchStatus: 'STORED' },
                                    { storageKey: { not: null } },
                                    { sourceUrl: { not: '' } },
                                ],
                            },
                            orderBy: { generatedAt: 'desc' },
                            take: 1,
                            select: { id: true }
                        },
                        items: {
                            select: { testName: true }
                        }
                    }
                },
                customer: { select: { name: true, mobile: true } }
            },
            orderBy: { createdAt: 'desc' },
            skip: (parseInt(page as string) - 1) * parseInt(limit as string),
            take: parseInt(limit as string)
        });
        const bookingIds = orders.map((order) => order.bookingId);
        const invoiceAuditLogs = bookingIds.length > 0
            ? await prisma.adminAuditLog.findMany({
                where: {
                    action: 'MANAGER_INVOICE_SENT',
                    entity: 'Booking',
                    targetId: { in: bookingIds },
                },
                orderBy: { createdAt: 'desc' },
            })
            : [];
        const invoiceAuditByBookingId = new Map<string, string>();
        invoiceAuditLogs.forEach((log) => {
            if (log.targetId && !invoiceAuditByBookingId.has(log.targetId)) {
                invoiceAuditByBookingId.set(log.targetId, log.createdAt.toISOString());
            }
        });
        const reportAuditLogs = bookingIds.length > 0
            ? await prisma.adminAuditLog.findMany({
                where: {
                    action: 'MANAGER_REPORT_SENT',
                    entity: 'Booking',
                    targetId: { in: bookingIds },
                },
                orderBy: { createdAt: 'desc' },
            })
            : [];
        const reportAuditByBookingId = new Map<string, string>();
        reportAuditLogs.forEach((log) => {
            if (log.targetId && !reportAuditByBookingId.has(log.targetId)) {
                reportAuditByBookingId.set(log.targetId, log.createdAt.toISOString());
            }
        });

        const managerOrders = orders as Array<typeof orders[number] & {
            booking: {
                paymentStatus: string;
                status: string;
                partnerBookingId: string | null;
                partnerStatus: string | null;
                reports: Array<{ id: string }>;
            };
        }>;

        res.json(managerOrders.map((order) => ({
            ...order,
            canSendInvoice: canSendInvoiceForBooking({
                paymentStatus: order.booking.paymentStatus,
                status: order.booking.status,
                partnerBookingId: order.booking.partnerBookingId,
                partnerStatus: order.booking.partnerStatus,
                managerOrder: { status: order.status },
            }),
            invoiceSentAt: invoiceAuditByBookingId.get(order.bookingId) || null,
            canSendReport: Boolean(order.booking.reports[0]?.id),
            reportSentAt: reportAuditByBookingId.get(order.bookingId) || null,
        })));
    } catch (error: any) {
        res.status(500).json({ error: error.message });
    }
});

export default router;
