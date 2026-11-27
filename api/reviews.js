import { db } from './_firebase.js';

/**
 * Public guest reviews endpoint (Vercel Serverless Function).
 *
 *   GET  /api/reviews
 *        Returns recent sanctuary reviews: { reviews: [...] }.
 *   POST /api/reviews
 *        Body: { name, rating, description, photos?, website_url? }
 *        Stores a validated review in Firestore `reviews`.
 */

const REVIEWS_COLLECTION = 'reviews';
const MAX_NAME_LENGTH = 60;
const MAX_DESCRIPTION_LENGTH = 500;
const MAX_PHOTOS = 3;
const MAX_PHOTO_CHARS = 220_000;
const MAX_TOTAL_PHOTOS_CHARS = 550_000;
const MAX_LIST_RESULTS = 30;
const DATA_URL_IMAGE_REGEX = /^data:image\/(?:webp|jpeg|png);base64,[A-Za-z0-9+/=]+$/;

// shortcut: in-memory rate limit resets on cold serverless starts; swap for Upstash/Redis if spam grows.
const RATE_WINDOW_MS = 15 * 60 * 1000;
const RATE_MAX_REQUESTS = 5;
const rateBuckets = new Map();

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

function parseBody(req) {
  if (!req.body) return {};
  if (typeof req.body === 'object') return req.body;
  try {
    return JSON.parse(req.body);
  } catch {
    return {};
  }
}

function getClientIp(req) {
  const forwarded = req.headers?.['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

export function isRateLimited(ip, now = Date.now()) {
  const cutoff = now - RATE_WINDOW_MS;
  const recent = (rateBuckets.get(ip) || []).filter((ts) => ts > cutoff);
  if (recent.length >= RATE_MAX_REQUESTS) {
    rateBuckets.set(ip, recent);
    return true;
  }
  recent.push(now);
  rateBuckets.set(ip, recent);
  return false;
}

export function validateReviewPayload(body) {
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  const description = typeof body?.description === 'string' ? body.description.trim() : '';
  const rating = Number(body?.rating);
  const rawPhotos = body?.photos;

  const fields = {};

  if (!name) {
    fields.name = 'Please enter your name to be credited on your review.';
  } else if (name.length > MAX_NAME_LENGTH) {
    fields.name = `Name must be ${MAX_NAME_LENGTH} characters or fewer.`;
  }

  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    fields.rating = 'Please select a star rating from 1 to 5.';
  }

  if (!description) {
    fields.description = 'Please share a short description of your visit.';
  } else if (description.length > MAX_DESCRIPTION_LENGTH) {
    fields.description = `Description must be ${MAX_DESCRIPTION_LENGTH} characters or fewer.`;
  }

  const photos = [];
  if (rawPhotos !== undefined && rawPhotos !== null) {
    if (!Array.isArray(rawPhotos)) {
      fields.photos = 'Photos must be uploaded as a list of images.';
    } else if (rawPhotos.length > MAX_PHOTOS) {
      fields.photos = `You can attach up to ${MAX_PHOTOS} photos per review.`;
    } else {
      let totalChars = 0;
      for (const item of rawPhotos) {
        if (typeof item !== 'string' || !DATA_URL_IMAGE_REGEX.test(item)) {
          fields.photos = 'Only compressed JPEG, PNG, or WebP images are supported.';
          break;
        }
        if (item.length > MAX_PHOTO_CHARS) {
          fields.photos = 'One of the photos exceeds the upload size limit. Please choose a smaller image.';
          break;
        }
        totalChars += item.length;
        if (totalChars > MAX_TOTAL_PHOTOS_CHARS) {
          fields.photos = 'Combined photo size is too large. Please upload fewer or smaller photos.';
          break;
        }
        photos.push(item);
      }
    }
  }

  return {
    isValid: Object.keys(fields).length === 0,
    fields,
    value: { name, rating, description, photos },
  };
}

function projectReview(docId, data) {
  return {
    id: docId,
    name: typeof data.name === 'string' ? data.name : 'Guest',
    rating: Number.isInteger(data.rating) ? data.rating : 5,
    description: typeof data.description === 'string' ? data.description : '',
    photos: Array.isArray(data.photos)
      ? data.photos.filter((p) => typeof p === 'string' && DATA_URL_IMAGE_REGEX.test(p)).slice(0, MAX_PHOTOS)
      : [],
    created_at: typeof data.created_at === 'string' ? data.created_at : null,
  };
}

async function handleGet(res) {
  const snapshot = await db
    .collection(REVIEWS_COLLECTION)
    .orderBy('created_at', 'desc')
    .limit(MAX_LIST_RESULTS)
    .get();

  const reviews = snapshot.docs.map((doc) => projectReview(doc.id, doc.data()));
  return sendJson(res, 200, { reviews }, { 'Cache-Control': 'no-store' });
}

async function handlePost(req, res) {
  const body = parseBody(req);

  if (typeof body.website_url === 'string' && body.website_url.trim().length > 0) {
    return sendJson(res, 201, {
      success: true,
      message: 'Thank you for sharing your review!',
    });
  }

  const clientIp = getClientIp(req);
  if (isRateLimited(clientIp)) {
    return sendJson(res, 429, {
      success: false,
      error: 'rate_limited',
      message: 'Too many review submissions right now. Please wait a few minutes and try again.',
    });
  }

  const { isValid, fields, value } = validateReviewPayload(body);
  if (!isValid) {
    return sendJson(res, 400, {
      success: false,
      error: 'validation_error',
      message: 'Please fix the highlighted fields and try again.',
      fields,
    });
  }

  const created_at = new Date().toISOString();
  const docRef = await db.collection(REVIEWS_COLLECTION).add({
    name: value.name,
    rating: value.rating,
    description: value.description,
    photos: value.photos,
    created_at,
  });

  return sendJson(res, 201, {
    success: true,
    message: 'Thank you! Your review has been published.',
    review: projectReview(docRef.id, { ...value, created_at }),
  });
}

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
    console.error('[api/reviews] Unexpected error:', error);
    return sendJson(res, 500, {
      success: false,
      error: 'server_error',
      message: 'Unable to process reviews right now. Please try again in a moment.',
    });
  }
}
