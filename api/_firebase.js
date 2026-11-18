try { process.loadEnvFile('.env.local'); } catch {}

import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

/**
 * Shared Firebase Admin SDK singleton.
 *
 * The underscore prefix (`_firebase.js`) keeps Vercel from exposing this file
 * as a public `/api/firebase` route — it is shared code imported by the real
 * endpoints (`reservations.js`, `chat.js`).
 *
 * Credentials come from environment variables (set them in the Vercel
 * dashboard under Project → Settings → Environment Variables, or in
 * `.env.local` when running `vercel dev`):
 *   - FIREBASE_PROJECT_ID
 *   - FIREBASE_CLIENT_EMAIL
 *   - FIREBASE_PRIVATE_KEY   (the multi-line service-account private key)
 *
 * The `getApps()` guard guarantees firebase-admin is initialized exactly once
 * per serverless instance, no matter how many endpoints import this module.
 */

function ensureFirebaseApp() {
  const projectId = process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const privateKey = process.env.FIREBASE_PRIVATE_KEY;

  if (!projectId || !clientEmail || !privateKey) {
    const missing = [
      !projectId && 'FIREBASE_PROJECT_ID',
      !clientEmail && 'FIREBASE_CLIENT_EMAIL',
      !privateKey && 'FIREBASE_PRIVATE_KEY',
    ].filter(Boolean);

    throw new Error(
      `Missing Firebase environment variable(s): ${missing.join(', ')}. ` +
        'Add them in Vercel (Project → Settings → Environment Variables) or in .env.local for `vercel dev`.'
    );
  }

  initializeApp({
    credential: cert({
      projectId,
      clientEmail,
      // Hosting providers (including Vercel) store the private key with
      // escaped "\n" sequences — convert them back into real newlines.
      privateKey: privateKey.replace(/\\n/g, '\n'),
    }),
  });
}

if (getApps().length === 0) {
  ensureFirebaseApp();
}

export const db = getFirestore();