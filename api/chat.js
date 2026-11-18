import { GoogleGenAI } from '@google/genai';
import { db } from './_firebase.js';

/**
 * AI availability chatbot (Vercel Serverless Function).
 *
 *   POST /api/chat
 *        Body: { message, history?: [{ role: 'user' | 'model', text }] }
 *          — also accepts an OpenAI-style `messages` array
 *            [{ role: 'user' | 'assistant', content }].
 *        Returns: { success: true, reply }
 *
 * The chatbot answers whether specific dates at Igbobolo are already booked.
 * It receives, via systemInstruction:
 *   - today's date (so "this weekend" etc. can be resolved),
 *   - every upcoming non-cancelled booking (check_in, check_out, service_type
 *     ONLY — zero personal guest details ever leave Firestore),
 *   - the sanctuary's service info, distilled from index.html and Services.html.
 *
 * Model: gemini-2.5-flash via @google/genai. Key: process.env.GEMINI_API_KEY.
 */

const RESERVATIONS_COLLECTION = 'reservations';
const MODEL = 'gemini-2.5-flash';
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const MAX_HISTORY_TURNS = 20;

/**
 * Service info distilled from index.html ("What Awaits", "Vistas & Spaces",
 * footer contact block) and Services.html (the four experience cards plus the
 * "Pool Oasis" and "Easy Mountain Trail" feature sections).
 */
const WEBSITE_INFO = `
Igbobolo Sanctuary — a privately owned mountain sanctuary located at Mt. Igbobolo, Hamtic, Antique, Philippines.
Tagline: "Your Private Mountain Sanctuary — discover tranquility among ancient trails, where luxury meets wilderness."

Services & Activities (from the website's Services page):
1. Swimming Pool ("The Pool Oasis" — the featured experience): a pristine swimming pool fed by natural
   mountain springs, with refreshingly cool water, lush tropical vegetation, panoramic mountain views and
   shaded lounging areas. Perfect for a refreshing morning swim, a lazy afternoon float, or a magical
   evening dip under the stars.
2. Hiking Adventure ("Easy Mountain Trail"): miles of carefully maintained trails winding through ancient
   forests, past hidden waterfalls and up to breathtaking viewpoints. Trails range from gentle nature walks
   perfect for families to challenging ascents for seasoned hikers. Highlights: multiple difficulty levels,
   scenic viewpoints, and the relaxing "Low Cortisol Hike".
3. Nature Exploration: discover the mountain's biodiversity — bird watching, forest meditation spots and
   photography opportunities, with a peaceful ambiance and dedicated meditation areas.
4. Outdoor Gatherings: outdoor dining, bonfire evenings and starlit conversations. Open spaces are perfect
   for family reunions, celebrations, or simply gathering around a fire. Highlights: bonfire areas,
   open-air dining, stargazing.
5. Nature Retreat (home page): reconnect with nature — fresh mountain air and peaceful surroundings.
   The home page also showcases the private pool oasis, mountain trails, and scenic vistas (Pool Area,
   Hiking Trails, Mountain Scenery).

Website pages: Home (index.html), About (About.html), Services (Services.html), Gallery (Gallery.html),
Contacts (Contacts.html).

Contact: MtIgbobolo@gmail.com | +63 968 633 5727 | Mt. Igbobolo, Hamtic, Antique.
Reservations: visitors do not log in — they book through the public reservation form on the website and can
ask you (this chat) whether specific dates are still available.
`.trim();

/* ---------------------------------- CORS ---------------------------------- */

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
};

function sendJson(res, statusCode, payload) {
  res.statusCode = statusCode;
  for (const [key, value] of Object.entries(CORS_HEADERS)) res.setHeader(key, value);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

function sendPreflight(res) {
  res.statusCode = 204;
  for (const [key, value] of Object.entries(CORS_HEADERS)) res.setHeader(key, value);
  res.end();
}

/* --------------------------- Firestore Helpers ---------------------------- */

// Today's date formatted as YYYY-MM-DD in Asia/Manila (the sanctuary's time zone).
function getTodayString() {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(new Date());
}

/**
 * Fetches upcoming non-cancelled bookings.
 * ONLY check_in, check_out, and service_type are returned — zero personal guest
 * details (names, emails, phones, notes) are read or passed to Gemini.
 */
async function fetchUpcomingBookings(todayString) {
  const snapshot = await db
    .collection(RESERVATIONS_COLLECTION)
    .where('status', '!=', 'cancelled')
    .get();

  return snapshot.docs
    .map((doc) => {
      const data = doc.data();
      return {
        check_in: typeof data.check_in === 'string' ? data.check_in : '',
        check_out: typeof data.check_out === 'string' ? data.check_out : '',
        service_type: typeof data.service_type === 'string' ? data.service_type : 'Reservation',
      };
    })
    .filter(
      (b) =>
        DATE_REGEX.test(b.check_in) &&
        DATE_REGEX.test(b.check_out) &&
        b.check_out >= todayString // keep current & future bookings
    )
    .sort((a, b) => a.check_in.localeCompare(b.check_in));
}

/* __PART3__ */
