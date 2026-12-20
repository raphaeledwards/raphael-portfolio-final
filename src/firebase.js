import { initializeApp } from "firebase/app";
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut } from "firebase/auth";
import { getFirestore } from "firebase/firestore";
import { getAnalytics, isSupported } from "firebase/analytics";
import { initializeAppCheck, ReCaptchaEnterpriseProvider, getToken as getAppCheckToken } from "firebase/app-check";

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
  measurementId: import.meta.env.VITE_FIREBASE_MEASUREMENT_ID
};

// Initialize Firebase and Services
let app;
let auth;
let db;
let googleProvider;
let analytics;
let appCheck;

try {
  // Simple validation to prevent crash if env vars are missing
  if (!firebaseConfig.apiKey) throw new Error("Missing Firebase API Key");

  app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  db = getFirestore(app);
  googleProvider = new GoogleAuthProvider();

  // App Check: proves requests to our own /api/* routes are coming from this
  // real browser page, not a script that minted a Firebase Auth token on its
  // own (trivial via signInAnonymously) and is calling the API directly.
  // Only initialized if a site key is configured - api/_verifyAppCheck.js
  // treats a missing token as a soft failure until APP_CHECK_ENFORCE is set,
  // so this is safe to roll out gradually.
  if (import.meta.env.VITE_RECAPTCHA_SITE_KEY) {
    // The Firebase console now registers App Check reCAPTCHA keys under
    // "Fraud Defense" (reCAPTCHA Enterprise) - the classic v3-only provider
    // option is deprecated/disabled for new registrations. The provider
    // class here must match how the key is registered server-side, or every
    // token exchange 400s.
    appCheck = initializeAppCheck(app, {
      provider: new ReCaptchaEnterpriseProvider(import.meta.env.VITE_RECAPTCHA_SITE_KEY),
      isTokenAutoRefreshEnabled: true
    });
  }

  // Initialize Analytics only if supported and configured
  if (firebaseConfig.measurementId) {
    isSupported().then(yes => yes && (analytics = getAnalytics(app))).catch(() => { });
  }

} catch (error) {
  console.error("Firebase Initialization Error:", error);
  // Keep these falsy (not a truthy dummy object) so `if (auth)` guards elsewhere
  // correctly skip real Firebase SDK calls like onAuthStateChanged, which throw
  // if handed something that isn't a real Auth instance.
  auth = null;
  db = null;
  googleProvider = null;
  appCheck = null;
}

export { auth, db, googleProvider };

// Returns an App Check token header to attach to our own /api/* fetches, or
// {} if App Check isn't configured/initialized - callers can always spread
// this into their headers object unconditionally.
export const getAppCheckHeader = async () => {
  if (!appCheck) return {};
  try {
    const { token } = await getAppCheckToken(appCheck, false);
    return { 'X-Firebase-AppCheck': token };
  } catch (error) {
    console.warn("App Check token fetch failed:", error.message);
    return {};
  }
};

// Helper functions (Robust exports)
export const signInWithGoogle = async () => {
  if (!auth || !googleProvider) throw new Error("Firebase Auth not initialized");
  return signInWithPopup(auth, googleProvider);
};

export const logout = async () => {
  if (!auth) return;
  return signOut(auth);
};