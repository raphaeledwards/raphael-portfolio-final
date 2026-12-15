import { jwtVerify, createRemoteJWKSet } from 'jose';

// Google's public signing keys for Firebase App Check tokens - same
// verify-without-a-service-account pattern as _verifyAuth.js.
const JWKS = createRemoteJWKSet(new URL('https://firebaseappcheck.googleapis.com/v1/jwks'));

// App Check proves a request to our own API came from this real web app
// instance (attested by reCAPTCHA v3), not a script that minted a Firebase
// Auth token on its own via signInAnonymously and is calling the API
// directly. Throws on a missing, malformed, expired, or wrong-project token.
async function verifyAppCheckToken(req) {
    const token = req.headers['x-firebase-appcheck'];
    if (!token) throw new Error('Missing App Check token');

    // messagingSenderId is the GCP project number, which is what App Check
    // tokens use as the issuer (not the string project ID).
    const projectNumber = process.env.VITE_FIREBASE_MESSAGING_SENDER_ID;
    const projectId = process.env.VITE_FIREBASE_PROJECT_ID;
    if (!projectNumber || !projectId) throw new Error('Server App Check not configured');

    return jwtVerify(token, JWKS, {
        issuer: `https://firebaseappcheck.googleapis.com/${projectNumber}`,
        audience: `projects/${projectId}`,
    });
}

// Soft-rollout gate: logs verification failures but does not block requests
// unless APP_CHECK_ENFORCE=true is set in the environment. Flip that on once
// real traffic has been observed passing verification - mirrors leaving
// Firebase App Check itself in "unenforced" mode in the console until then.
export async function checkAppCheck(req) {
    try {
        await verifyAppCheckToken(req);
    } catch (error) {
        console.warn('[AppCheck] verification failed:', error.message);
        if (process.env.APP_CHECK_ENFORCE === 'true') throw error;
    }
}
