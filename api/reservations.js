import { db } from './_firebase.js';

/**
 * Public reservation endpoints (Vercel Serverless Function).
 *
 *   GET  /api/reservations
 *        Returns ONLY non-sensitive, booked date ranges so visitors (and the
 *        chatbot) can see availability:
 *            { booked: [{ check_in, check_out, service_type, status }] }
 *        Guest names, emails, phone numbers and notes are never returned.
 *
 *   POST /api/reservations
 *        Body: { guest_name, email, phone, check_in, check_out, guests,
 *                service_type, notes }
 *        Validates the payload, rejects date ranges that overlap an existing
 *        non-cancelled reservation, and otherwise stores the booking with
 *        status 'confirmed'.
 *
 * Firestore collection: `reservations`
 */

const RESERVATIONS_COLLECTION = 'reservations';

// The ONLY fields this API ever exposes publicly about a booking.
// (guest_name / email / phone / notes are write-only — never echoed back.)
const PUBLIC_BOOKING_FIELDS = ['check_in', 'check_out', 'service_type', 'status'];

// All required POST fields; `notes` is optional.
const REQUIRED_TEXT_FIELDS = ['guest_name', 'email', 'phone', 'service_type'];

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Loose sanity caps to keep abusive payloads out of the database.
const MAX_TEXT_LENGTH = 120;
const MAX_NOTES_LENGTH = 1000;
const MAX_GUESTS = 100;

/* ---------------------------------- CORS ---------------------------------- */

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
};

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  res.statusCode = statusCode;
  for (const [key, value] of Object.entries(CORS_HEADERS)) res.setHeader(key, value);
  for (const [key, value] of Object.entries(extraHeaders)) res.setHeader(key, value);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

function sendPreflight(res) {
  res.statusCode = 204;
  for (const [key, value] of Object.entries(CORS_HEADERS)) res.setHeader(key, value);
  res.end();
}

/* ------------------------------- Validation ------------------------------- */

// Vercel already parses JSON bodies, but be defensive about string bodies.
function parseBody(req) {
  if (!req.body) return {};
  if (typeof req.body === 'object') return req.body;
  try {
    return JSON.parse(req.body);
  } catch {
    return {};
  }
}

// Accepts only real calendar dates in YYYY-MM-DD form (rejects 2026-02-30 etc).
function isValidDateString(value) {
  if (typeof value !== 'string' || !DATE_REGEX.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function cleanText(value, maxLength) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLength);
}

/* ------------------------------ Firestore I/O ----------------------------- */

/**
 * Returns every non-cancelled booking projected down to PUBLIC_BOOKING_FIELDS.
 * Building the objects explicitly guarantees personal data can never leak,
 * even if extra fields are added to the documents later.
 */
async function fetchPublicBookings() {
  const snapshot = await db
    .collection(RESERVATIONS_COLLECTION)
    .where('status', '!=', 'cancelled')
    .get();

  return snapshot.docs
    .map((doc) => {
      const data = doc.data();
      const projected = {};
      for (const field of PUBLIC_BOOKING_FIELDS) {
        projected[field] = data[field] ?? null;
      }
      return projected;
    })
    .sort((a, b) => String(a.check_in).localeCompare(String(b.check_in)));
}

/* --------------------------------- Handlers -------------------------------- */

async function handleGet(res) {
  const booked = await fetchPublicBookings();
  sendJson(res, 200, { booked }, { 'Cache-Control': 'no-store' });
}

async function handlePost(req, res) {
  const body = parseBody(req);

  const guest_name = cleanText(body.guest_name, MAX_TEXT_LENGTH);
  const email = cleanText(body.email, MAX_TEXT_LENGTH);
  const phone = cleanText(body.phone, MAX_TEXT_LENGTH);
  const check_in = cleanText(body.check_in, 10);
  const check_out = cleanText(body.check_out, 10);
  const service_type = cleanText(body.service_type, MAX_TEXT_LENGTH);
  const notes = cleanText(body.notes, MAX_NOTES_LENGTH);
  const guests = Number(body.guests);

  // ---- Field validation ---------------------------------------------------
  const fieldErrors = {};
  for (const field of REQUIRED_TEXT_FIELDS) {
    const value = { guest_name, email, phone, service_type }[field];
    if (!value) fieldErrors[field] = 'This field is required.';
  }
  if (email && !EMAIL_REGEX.test(email)) {
    fieldErrors.email = 'Please provide a valid email address.';
  }
  if (!Number.isInteger(guests) || guests < 1 || guests > MAX_GUESTS) {
    fieldErrors.guests = `Guests must be a whole number between 1 and ${MAX_GUESTS}.`;
  }
  if (!isValidDateString(check_in)) {
    fieldErrors.check_in = 'Check-in must be a valid date in YYYY-MM-DD format.';
  }
  if (!isValidDateString(check_out)) {
    fieldErrors.check_out = 'Check-out must be a valid date in YYYY-MM-DD format.';
  }
  if (isValidDateString(check_in) && isValidDateString(check_out) && check_out <= check_in) {
    fieldErrors.check_out = 'Check-out must be after check-in.';
  }

  if (Object.keys(fieldErrors).length > 0) {
    return sendJson(res, 400, {
      success: false,
      error: 'validation_error',
      message: 'Please fix the highlighted fields and try again.',
      fields: fieldErrors,
    });
  }

  // ---- Date-overlap check ---------------------------------------------------
  // A requested range collides with an existing non-cancelled booking when
  //   existing.check_in < check_out && existing.check_out > check_in
  // Dates are plain YYYY-MM-DD strings, so string comparison === date order.
  const snapshot = await db
    .collection(RESERVATIONS_COLLECTION)
    .where('status', '!=', 'cancelled')
    .get();

  const conflicts = snapshot.docs
    .map((doc) => doc.data())
    .filter(
      (existing) =>
        isValidDateString(existing.check_in) &&
        isValidDateString(existing.check_out) &&
        existing.check_in < check_out &&
        existing.check_out > check_in
    )
    .map((existing) => ({
      check_in: existing.check_in,
      check_out: existing.check_out,
      service_type: existing.service_type || 'Reservation',
    }))
    .sort((a, b) => a.check_in.localeCompare(b.check_in));

  if (conflicts.length > 0) {
    const ranges = conflicts
      .map((c) => `${c.check_in} to ${c.check_out} (${c.service_type})`)
      .join(', ');
    return sendJson(res, 409, {
      success: false,
      error: 'date_conflict',
      message:
        `Sorry, ${check_in} to ${check_out} is no longer available — those dates are already booked ` +
        `(${ranges}). Please choose different dates and try again.`,
      conflicts,
    });
  }

  // ---- Create the reservation ----------------------------------------------
  const docRef = await db.collection(RESERVATIONS_COLLECTION).add({
    guest_name,
    email,
    phone,
    check_in,
    check_out,
    guests,
    service_type,
    notes, // '' when the visitor left it empty
    status: 'confirmed',
    created_at: new Date().toISOString(),
  });

  return sendJson(res, 201, {
    success: true,
    message:
      `Reservation confirmed for ${check_in} to ${check_out} (${service_type}). ` +
      "We can't wait to welcome you to Igbobolo!",
    reservation: {
      id: docRef.id,
      check_in,
      check_out,
      service_type,
      status: 'confirmed',
    },
  });
}

/* --------------------------------- Routing --------------------------------- */

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    return sendPreflight(res);
  }

  try {
    if (req.method === 'GET') {
      return await handleGet(res);
    }
    if (req.method === 'POST') {
      return await handlePost(req, res);
    }
    return sendJson(
      res,
      405,
      {
        success: false,
        error: 'method_not_allowed',
        message: `Method ${req.method} is not allowed. Use GET or POST.`,
      },
      { Allow: 'GET, POST, OPTIONS' }
    );
  } catch (error) {
    console.error('[api/reservations] Unexpected error:', error);
    return sendJson(res, 500, {
      success: false,
      error: 'server_error',
      message: 'Something went wrong while processing your reservation. Please try again in a moment.',
    });
  }
}


