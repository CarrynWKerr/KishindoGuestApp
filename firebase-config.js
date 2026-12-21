// ══════════════════════════════════════════════════════════════
// KISHINDO CONSERVATION RESERVE — FIREBASE CONFIGURATION
// ══════════════════════════════════════════════════════════════

/**
 * The production web-app configuration is injected by the deployment workflow
 * from the FIREBASE_WEB_CONFIG_JSON repository secret. Never put service-account
 * credentials in this file. LocalStorage fallback is limited to localhost.
 */
window.KISHINDO_FIREBASE_CONFIG = {
  apiKey: "AIzaSy_REPLACE_WITH_YOUR_FIREBASE_API_KEY",
  authDomain: "kishindo-reserve.firebaseapp.com",
  projectId: "kishindo-reserve",
  storageBucket: "kishindo-reserve.appspot.com",
  messagingSenderId: "1234567890",
  appId: "1:1234567890:web:abcdef123456"
};
