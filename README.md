# Diction — PWA

English speaking practice app: **Shadow · Read · Slice · Log**. Mobile-first PWA, no build step, no framework — plain HTML/CSS/ES modules.

## Latest (round-17)

- **Mic permission popup** — mic block ho ya abhi tak na mili: patli text-line ki jagah branded sheet. Fresh users = one-tap "Allow microphone" (Chrome ka native prompt); blocked users = numbered steps (browser tab vs installed app dono ke liye) + app khud permission watch karta hai (poll + tab-switch) — allow hote hi modal band aur session auto-resume
- **Login** — one-tap: **Sign in with [Google]** (demo identity, koi password nahi) ya **Continue without signing in** (warning popup: data sirf isi browser me, cookies/site-data clear = delete; Cancel/Confirm ke baad hi app khulta hai)
- **Install pill** — login top-right: tap → browser ka native PWA install popup
- **Log** — ek big pill me 4 segments: Sessions / Weak words / Mastered / Library (sab single-line, aligned); Mastered = apna view
- **Sheets vs tabbar** — sheet hamesha floating bar ke upar ruk-ta hai (16px gap), bar backdrop ke upar visible (z: backdrop 30 < bar 45 < sheet 50)
- **"+" sheets uniform** — Shadow/Read/Slice: input + textarea + PASTE FROM CLIPBOARD + SAVE (koi labels/helper nahi); header har tab ka context ke hisaab se
- **PWA colors** — manifest `#0C0C0E`: installed app me white area nahi
- Buttons par box-shadow nahi — sirf hover/press states

## Kya naya hai (v2)

- **App loader** — glowing-orb boot animation (AI-loader style)
- **Login screen** — top par bada "Diction" headline + "speak up!" script accent + app stickers (mic, bubble, Aa, headphones, zap), neeche **Sign in with Google** + **Continue without signing in** (warning popup ke saath)
- **Auth** — session gate only: Google (demo identity) ya guest, local device par; koi password kabhi store nahi hota
- **Pill bottom-nav** — bottom-nav-bar reference: active tab par label expand hota hai
- **Dark / Light / System theme** — single icon toggle (login top-right + har tab ke topbar mein), poore app par lagu
- **Buttons** — flat, hard border, **no shadows**; hover/press states only
- **Read tab: scroll word-reveal** — scroll karte hi words dim → lit hote hain (gooseui-scroll-word-reveal style)
- **Log tab (naya)** — streak/sessions/weak-words stats, session history (detail + delete + heard missed words), weak-words master/un-master
- **Fixes** — missing `log.js/log.css` tha (placeholder dikhata tha), `sw.js` ke ghayab file references saaf kiye, settings gear hamesha topbar me (pehle kahin se khul hi nahi tha)

## Files

| File | Kaam |
|---|---|
| `index.html` | Shell: loader + login + app, CSP |
| `style.css` | Design system: mono theme tokens, buttons, pill tabbar, sheets, toasts |
| `login.css` | Login screen (stickers, form, animations) |
| `theme.js` | Theme state (system/light/dark), first-paint par apply |
| `auth.js` | session gate: init/signOut + Google (demo) / guest sign-in |
| `firebase-config.js` | Placeholder for a future real Firebase/Google setup (aaj empty = demo mode) |
| `app.js` | Boot, auth gate, 4-tab routing, sheets, sessions, settings |
| `log.js` / `log.css` | Log tab |
| `shadowing/teleprompter/slice` | Original modules (logic mostly unchanged) |
| `sw.js` | Service worker (offline shell) |

## Firebase (future)

Aaj app **demo mode** me chalta hai: "Sign in with [Google]" ek instant local identity hai, guest bina login ke — koi password liya ya store nahi jaata. Real Google sign-in add karne ka plan:

1. [Firebase Console](https://console.firebase.google.com) → Authentication → Sign-in method → **Google enable** karo
2. Project settings → Your apps → Web app → config copy karke `firebase-config.js` me paste karo
3. `auth.js` me `googleSignIn()` ke liye Firebase Google flow (popup/redirect) wire karo

Jab tak wo nahi hota, `firebase-config.js` empty rehne do — app waise hi theek chalta hai.

## Run locally

```bash
python3 -m http.server 8080
# http://localhost:8080
```

(ES modules + service worker ke liye HTTP server zaroori hai, `file://` se nahi chalega.)

## Deploy

Kisi bhi static host par: **GitHub Pages / Netlify / Vercel** — bas same files upload. HTTPS host par PWA install + mic + speech recognition sab kaam karenge.

## Notes

- Login sirf gate hai — practice data (texts, sessions, weak words) device par hi rehta hai (localStorage), chahe login ho ya na ho.
- Sign-in one-tap hai: Google (demo identity jab tak Firebase config na ho) ya guest mode (bina login, warning popup ke baad).
- Theme switch login screen ke top-right pill se aur Settings se — dono jagah se.
