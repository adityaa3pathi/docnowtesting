import { Router } from 'express';
import { HealthiansAdapter } from '../adapters/healthians';
import { getGeodataFromPincode } from '../utils/geocoding';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth';
import { rateLimiter } from '../middleware/rateLimiter';
import { LookupError, placeDetails, reverseGeocode, searchPlaces } from '../services/placesLookup';

const router = Router();
const healthians = HealthiansAdapter.getInstance();

// GET /api/location/serviceability?lat=...&long=...&zipcode=...
router.get('/serviceability', async (req, res) => {
    const { lat, long, zipcode } = req.query;

    if (!lat || !long || !zipcode) {
        return res.status(400).json({ error: 'Missing lat, long, or zipcode' });
    }

    try {
        const data = await healthians.checkServiceability(
            lat as string,
            long as string,
            zipcode as string
        );
        res.json(data);
    } catch (error) {
        res.status(500).json({ error: 'Failed to check serviceability' });
    }
});

// GET /api/location/active-zipcodes
router.get('/active-zipcodes', async (req, res) => {
    try {
        const data = await healthians.getActiveZipcodes();
        res.json(data);
    } catch (error) {
        res.status(500).json({ error: 'Failed to fetch active zipcodes' });
    }
});

// GET /api/location/geocode?pincode=...
router.get('/geocode', async (req, res) => {
    const { pincode } = req.query;

    if (!pincode || typeof pincode !== 'string') {
        return res.status(400).json({ error: 'Missing Pincode' });
    }

    try {
        const geodata = await getGeodataFromPincode(pincode);
        if (geodata) {
            res.json(geodata);
        } else {
            res.status(404).json({ error: 'Location not found for this pincode' });
        }
    } catch (error) {
        res.status(500).json({ error: 'Geocoding failed' });
    }
});

// ── Address lookup for the app (Google on the server; the app's key only draws maps) ──
// Signed in only and rate limited: every call is a paid Google request.
const lookupGuard = [authMiddleware, rateLimiter(120, 600, 'location_lookup')] as const;
const coord = (min: number, max: number) => z.coerce.number().min(min).max(max);
const session = z.string().trim().max(64).regex(/^[\w-]*$/).optional();
const searchQuery = z.object({ q: z.string().trim().min(2).max(120), session, lat: coord(-90, 90).optional(), lng: coord(-180, 180).optional() });
const pointQuery = z.object({ lat: coord(-90, 90), lng: coord(-180, 180) });

function lookupFail(res: any, e: unknown) {
    if (e instanceof LookupError) return res.status(e.status).json({ error: e.message });
    return res.status(500).json({ error: 'Address lookup failed' });
}

// GET /api/location/search?q=...&session=...&lat=&lng=
router.get('/search', ...lookupGuard, async (req, res) => {
    const parsed = searchQuery.safeParse(req.query);
    if (!parsed.success) return res.status(400).json({ error: 'Type at least 2 letters to search' });
    const { q, session: token, lat, lng } = parsed.data;
    try {
        const near = lat !== undefined && lng !== undefined ? { latitude: lat, longitude: lng } : undefined;
        res.json({ suggestions: await searchPlaces(q, { sessionToken: token, near }) });
    } catch (e) { lookupFail(res, e); }
});

// GET /api/location/place/:placeId?session=...
router.get('/place/:placeId', ...lookupGuard, async (req, res) => {
    const id = z.string().trim().min(1).max(300).regex(/^[\w-]+$/).safeParse(req.params.placeId);
    const token = session.safeParse(req.query.session);
    if (!id.success || !token.success) return res.status(400).json({ error: 'Unknown place' });
    try {
        res.json(await placeDetails(id.data, token.data));
    } catch (e) { lookupFail(res, e); }
});

// GET /api/location/reverse?lat=...&lng=...
router.get('/reverse', ...lookupGuard, async (req, res) => {
    const parsed = pointQuery.safeParse(req.query);
    if (!parsed.success) return res.status(400).json({ error: 'Missing or invalid lat/lng' });
    try {
        const place = await reverseGeocode(parsed.data.lat, parsed.data.lng);
        if (!place) return res.status(404).json({ error: 'No address found here' });
        res.json(place);
    } catch (e) { lookupFail(res, e); }
});

export default router;
