# Diction — PWA

English speaking practice app: **Shadow · Read · Slice · Log**. Mobile-first PWA, no build step, no framework — plain HTML/CSS/ES modules.

## Latest (round-4)

- **Uniform session docks** — har tab ek jaisa: Pause/Resume left, Finish/Stop right (dono red)
- **Shadow** — status pill + "Sentence n of total" ek hi row; live mic waveform; turn ab aapke rukne par hi end (0.85s silence)
- **Slice** — Cut/Missed/Streak ab ek chhote pill me (Listening ke bagal)
- **Karaoke word-highlight hata** — sentences plain text; Read me scroll word-reveal rehta hai
- **Tab bar** — active tab ka pill andar inset (4px/8px margins)
- Buttons par box-shadow nahi — sirf hover/press states

## Kya naya hai (v2)

- **App loader** — glowing-orb boot animation (AI-loader style)
- **Login screen** — top par bada "Diction" headline + script accent + app stickers (mic, bubble, Aa, headphones, zap), neeche sirf **email + password** sign-in (pro-sign-in-animation style)
- **Auth** — Firebase Auth (REST, no SDK bundle) with automatic **demo/local fallback** jab tak config fill nahi kiya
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
| `auth.js` | signIn/signOut — Firebase REST ya local demo mode |
| `firebase-config.js` | **Yahan apna Firebase config fill karo** |
| `app.js` | Boot, auth gate, 4-tab routing, sheets, sessions, settings |
| `log.js` / `log.css` | Log tab |
| `shadowing/teleprompter/slice` | Original modules (logic mostly unchanged) |
| `sw.js` | Service worker (offline shell) |

## Firebase setup (jab ready ho)

1. [Firebase Console](https://console.firebase.google.com) → Project → Authentication → Sign-in method → **Email/Password enable** karo
2. Project settings → Your apps → Web app → config copy karo
3. `firebase-config.js` me paste karo:

```js
export const firebaseConfig = {
  apiKey: "AIza...",
  authDomain: "your-app.firebaseapp.com",
  projectId: "your-app",
  appId: "1:xxx:web:xxx"
};
```

Tab tak config empty hai → app **Demo mode** me chalega (login sirf usi device par save hota hai). Config fill karte hi real Firebase Auth on ho jayega — code change nahi karna.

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
- Sign-in par pehli baar account automatically ban jata hai (sirf email+password, koi aur option nahi).
- Theme switch login screen ke top-right pill se aur Settings se — dono jagah se.
