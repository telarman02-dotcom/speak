/* Diction - firebase-config.js
 * Apna Firebase config yahan fill karo (Firebase Console > Project settings > Your apps > SDK setup).
 * Jab tak yahan values empty/placeholder hain, app "Demo mode" chalega (local login on this device).
 *
 * Example:
 *   export const firebaseConfig = {
 *     apiKey: "AIza...",
 *     authDomain: "diction-app.firebaseapp.com",
 *     projectId: "diction-app",
 *     appId: "1:123456:web:abc..."
 *   };
 */
export const firebaseConfig = {
  apiKey: '',
  authDomain: '',
  projectId: '',
  appId: ''
};

export function isConfigured() {
  return !!(firebaseConfig.apiKey && firebaseConfig.projectId && firebaseConfig.appId);
}
