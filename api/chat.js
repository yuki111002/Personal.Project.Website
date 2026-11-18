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

Website pages: Home (index.html), About (About.html), Services (Services.html),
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

/* ----------------------------- Chat Handler ------------------------------- */

function parseBody(req) {
  if (!req.body) return {};
  if (typeof req.body === 'object') return req.body;
  try {
    return JSON.parse(req.body);
  } catch {
    return {};
  }
}

function normalizeHistory(rawHistory) {
  if (!Array.isArray(rawHistory)) return [];

  const cleaned = rawHistory
    .map((item) => {
      if (!item || typeof item !== 'object') return null;
      const rawRole = typeof item.role === 'string' ? item.role.toLowerCase() : '';
      const role = rawRole === 'assistant' || rawRole === 'model' ? 'model' : rawRole === 'user' ? 'user' : null;
      const text =
        typeof item.text === 'string'
          ? item.text.trim()
          : typeof item.content === 'string'
            ? item.content.trim()
            : '';
      if (!role || !text) return null;
      return { role, parts: [{ text: text.slice(0, 2000) }] };
    })
    .filter(Boolean)
    .slice(-MAX_HISTORY_TURNS);

  // Gemini expects conversation history to begin with a user turn.
  while (cleaned.length > 0 && cleaned[0].role !== 'user') {
    cleaned.shift();
  }

  return cleaned;
}

function extractUserInput(body) {
  const directMessage = typeof body.message === 'string' ? body.message.trim() : '';
  if (directMessage) {
    const rawHistory = Array.isArray(body.history)
      ? body.history
      : Array.isArray(body.messages)
        ? body.messages
        : [];
    return { message: directMessage, history: normalizeHistory(rawHistory) };
  }

  if (Array.isArray(body.messages) && body.messages.length > 0) {
    const msgs = [...body.messages];
    const last = msgs[msgs.length - 1];
    const lastRole = typeof last?.role === 'string' ? last.role.toLowerCase() : '';
    const lastText =
      typeof last?.content === 'string'
        ? last.content.trim()
        : typeof last?.text === 'string'
          ? last.text.trim()
          : '';
    if (lastRole === 'user' && lastText) {
      msgs.pop();
      return { message: lastText, history: normalizeHistory(msgs) };
    }
  }

  return { message: '', history: [] };
}

function buildSystemInstruction(todayString, bookings) {
  const bookingsSection =
    bookings.length > 0
      ? bookings
          .map((b) => `- ${b.check_in} to ${b.check_out} (${b.service_type})`)
          .join('\n')
      : '- No upcoming confirmed bookings on file right now (all upcoming dates are currently open).';

  return `
You are the warm, concise, and helpful availability concierge for Igbobolo Sanctuary.

${WEBSITE_INFO}

Today's date (Asia/Manila): ${todayString}

Upcoming non-cancelled bookings (ONLY check-in, check-out, and service type):
${bookingsSection}

Guidelines:
1. Date availability checks:
   - A booking from check_in to check_out occupies nights from check_in up to (but not including) check_out. A requested range [req_in, req_out] conflicts only if existing.check_in < req_out AND existing.check_out > req_in. Same-day check-out/check-in turnover is allowed.
   - Resolve relative dates like "today", "tomorrow", "this weekend", or "next Friday" using Today's date (${todayString}) in Asia/Manila, and mention the exact YYYY-MM-DD or calendar dates you checked so the guest is confident.
   - If the requested dates are available, clearly say they are currently open and invite the guest to reserve at Services.html#reservation-section.
   - If any requested dates overlap an existing booking, clearly state which booked date range conflicts and suggest nearby open dates.
2. Rates, packages & experiences:
   - Reservation package options on the form are: Day Tour & Pool Access, Overnight Mountain Stay, Guided Hiking Adventure, Outdoor Gathering / Event, and Nature Retreat.
   - Do NOT invent or guess prices or peso amounts because specific rates are not published on the website. Instead, describe what is included in the sanctuary's experiences and invite the visitor to contact +63 968 633 5727 or MtIgbobolo@gmail.com for current pricing, or submit a request via Services.html#reservation-section.
3. Privacy & tone:
   - Never mention or guess any guest names, emails, phone numbers, or private notes.
   - Keep replies concise, friendly, and easy to read (2-4 short sentences or a brief bullet list).
`.trim();
}

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    return sendPreflight(res);
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST, OPTIONS');
    return sendJson(res, 405, {
      success: false,
      error: 'method_not_allowed',
      message: `Method ${req.method} is not allowed. Use POST.`,
    });
  }

  try {
    const body = parseBody(req);
    const { message, history } = extractUserInput(body);

    if (!message) {
      return sendJson(res, 400, {
        success: false,
        error: 'validation_error',
        message: 'Please enter a message before sending.',
      });
    }

    if (message.length > 1500) {
      return sendJson(res, 400, {
        success: false,
        error: 'validation_error',
        message: 'Your message is too long. Please keep it under 1,500 characters.',
      });
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      console.error('[api/chat] Missing GEMINI_API_KEY environment variable.');
      return sendJson(res, 500, {
        success: false,
        error: 'configuration_error',
        message:
          'The availability assistant is temporarily offline. Please check dates on our Reservation Inquiry form or contact +63 968 633 5727.',
      });
    }

    const todayString = getTodayString();
    const bookings = await fetchUpcomingBookings(todayString);
    const systemInstruction = buildSystemInstruction(todayString, bookings);

    const ai = new GoogleGenAI({ apiKey });
    const contents = [...history, { role: 'user', parts: [{ text: message }] }];

    const response = await ai.models.generateContent({
      model: MODEL,
      contents,
      config: {
        systemInstruction,
        temperature: 0.4,
      },
    });

    const reply = typeof response?.text === 'string' ? response.text.trim() : '';
    if (!reply) {
      return sendJson(res, 502, {
        success: false,
        error: 'empty_response',
        message: 'I could not generate a response right now. Please try again in a moment.',
      });
    }

    return sendJson(res, 200, {
      success: true,
      reply,
    });
  } catch (error) {
    console.error('[api/chat] Unexpected error:', error);
    return sendJson(res, 500, {
      success: false,
      error: 'server_error',
      message:
        'Unable to check availability right now. Please try again in a moment or reach us at MtIgbobolo@gmail.com.',
    });
  }
}
