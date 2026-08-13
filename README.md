# Chat & Video Call — accounts, chat, audio/video calling, web + Android

A real-time chat and calling app with actual accounts (sign up once, log back into the
same account anywhere), presence, 1:1 chat, and audio/video calling — up to 8 people per
call. Runs as a Node/Express + Socket.IO server on Koyeb, with two clients: the web app
(any browser) and a native Android app that wraps the same web app in a WebView.

## What's new in this version

- **Real accounts.** Username + password, hashed with bcrypt, persisted server-side —
  not just a random name stored in your browser. Log in from any device and it's the same
  account, same contacts, same chat history.
- **Android app.** A proper installable Android app (not just "open the website") that
  wraps the same web client, with correct camera/microphone permission handling for
  WebRTC calls.

Everything from the previous version — presence, 1:1 chat, audio/video calling with a
ring/accept flow, group calls, fullscreen video, adaptive bitrate/codec tuning — is
unchanged underneath; it's now just tied to a real account instead of a random per-browser
identity.

## Accounts: how it works

- Sign up with a username and password. You also pick a display name (defaults to a fun
  random suggestion, editable any time) — the username is your fixed login handle, the
  display name is what other people see, similar to how a lot of apps separate `@handle`
  from a display name.
- Log in from any browser or from the Android app and you're the same account — same
  online status, same chat threads, same contacts.
- Passwords are hashed with bcrypt before they're ever written to disk — the server never
  stores or logs plaintext passwords.
- Sessions use a JWT stored on the device (valid 180 days), checked silently against the
  server every time you open the app — if it's still valid you go straight to your chat
  list; if not, you're asked to log in again.
- You can be logged into the same account on multiple devices at once (e.g. phone + web)
  — both get messages and incoming calls.

### ⚠️ Important: for accounts to actually persist, read this

The server stores accounts and chat history as JSON files on disk (see `store.js`) — no
external database required, which keeps deployment simple. But a Koyeb container's local
disk is **not persistent by default**: a redeploy, restart, or a free-tier instance
scaling to zero wipes it. For "sign up once, same account every time" to actually hold
across restarts, you need one of:

**Option A — Koyeb Volume (recommended, matches "everything on my Koyeb")**
Koyeb Volumes give you a persistent disk mounted into your container, but they currently
require a **Standard (paid) instance** — not available on the free tier — and `scale=1`
(fine for this app; it's a single Node process anyway).
1. In the Koyeb dashboard, create a Volume (1 GB is plenty for this app's scale).
2. Attach it to your service, mounted at e.g. `/data`.
3. Set the environment variable `DATA_DIR=/data` on the service.
4. Redeploy. From then on, `users.json` and `messages.json` live on the Volume and survive
   restarts/redeploys.

**Option B — Free tier, accept the tradeoff**
Without a Volume, the app still works fine session-to-session while the instance stays
up — but a redeploy or a free-tier scale-to-zero cycle resets all accounts and chat
history back to empty. Fine for testing/demos, not for something you want to rely on.

**Option C — External database**
If you'd rather not deal with Volumes at all (or want to scale beyond one instance later),
swap `store.js` for a real database (Postgres, Redis, etc. — plenty of free-tier hosted
options exist, e.g. Neon for Postgres). The rest of the app doesn't need to change — every
other file only ever calls the functions `store.js` exports (`findUserByUsername`,
`createUser`, `getHistory`, etc.), so swapping the implementation behind those functions is
a contained change, not a rewrite.

**Also set `JWT_SECRET`** as a Koyeb environment variable (any long random string). Without
it, the server generates a random secret on each boot, which means every restart
invalidates existing login sessions — annoying (forces re-login) but not destructive; your
account and password are unaffected either way since those live in the data store, not in
the token.

## Deploy to Koyeb

1. Push this whole folder (including `android/` — Koyeb only builds from the Dockerfile at
   the repo root, so the Android project sitting alongside it is harmless) to a GitHub repo.
2. In the Koyeb dashboard: **Create Service → Deploy from GitHub**, pick the repo. Koyeb
   detects the included `Dockerfile` automatically.
3. Set the port to `8000`.
4. Set environment variables: `JWT_SECRET` (required for stable sessions) and, if you're
   using a Volume, `DATA_DIR=/data` (see above).
5. If you want persistence, attach a Volume as described above (requires switching to a
   Standard instance).
6. Deploy — you get a public `https://<your-app>.koyeb.app` URL. HTTPS is required for
   camera/mic access, which Koyeb provides automatically.

## Run locally

```bash
npm install
npm start
```

Open `http://localhost:8000`. Data is written to `./data/` by default (override with the
`DATA_DIR` env var). Set `JWT_SECRET` in a `.env` file or your shell if you want login
sessions to survive local server restarts too.

## The Android app

The `android/` folder is a complete Android Studio project. It's a **WebView wrapper**,
not a from-scratch native rewrite — it loads your deployed Koyeb URL inside a full-screen
WebView and handles the Android-specific plumbing that a browser normally handles for you
(camera/mic permission bridging, keeping the WebView alive across screen rotation so an
active call doesn't drop, launcher icon, app theming). All the actual chat/call logic is
still the same web app — this just gets it onto a phone as an installable app with its own
icon, rather than "open Chrome and type a URL."

**Why WebView instead of a fully native rewrite:** a true native Android client (Kotlin +
Google's WebRTC Android SDK, native UI, etc.) is a substantially larger undertaking —
different networking stack, different UI toolkit, foreground services for backgrounded
calls, and no way for me to compile or test it without an Android SDK and emulator, which
this environment doesn't have. The WebView approach reuses a codebase that's actually been
checked file-by-file, ships the exact same features, and gets you a real installable app
today. If you outgrow it later (e.g. want calls to keep working while the app is
backgrounded, or a fully native feel), the web client's logic in `public/app.js` is the
reference implementation to port.

### Before you build

Open `android/app/build.gradle` and change this line to your actual deployed Koyeb URL:

```groovy
buildConfigField "String", "APP_URL", "\"https://your-app-name.koyeb.app\""
```

It must be `https://` — camera/mic access requires a secure context, and cleartext
(`http://`) traffic is blocked in production by `network_security_config.xml` (it's only
allowed for `10.0.2.2`/`localhost`, i.e. testing against a server on your own machine from
the Android emulator).

### Build & run

1. Open the `android/` folder in Android Studio (File → Open, select the `android` folder
   — not the repo root).
2. Let Gradle sync. Android Studio will offer to generate the Gradle wrapper jar
   automatically if it's missing — accept that prompt (I didn't include the binary wrapper
   jar in this delivery since it can't be represented as text; the `gradle-wrapper.properties`
   file that pins the Gradle version is already there).
3. Run on a device or emulator (▶ button). On first launch it'll ask for Camera and
   Microphone permissions — accept both, or calls won't work.
4. To publish: Build → Generate Signed Bundle/APK, following Android's standard signing
   flow (you'll need to create a keystore if you don't have one — Android Studio walks
   you through it).

### What I could verify vs. what I couldn't

I don't have an Android SDK, Gradle, or emulator in this environment, so unlike the web
app (which I could syntax-check and cross-reference exhaustively), I could not compile or
run this Android project. What I did check:
- Every XML resource file is well-formed (parsed successfully).
- `MainActivity.kt` was read through manually and its structure verified (balanced
  braces/blocks).
- All dependency versions and the Gradle/AGP/Kotlin pairing are conservative, well-
  established combinations, not bleeding-edge — chosen specifically to minimize the risk of
  a version-mismatch build error you'd have to debug blind.

Still — please build it and see what happens before assuming it's flawless. If Android
Studio reports an error, paste it to me and I'll fix it; that loop is much faster than me
guessing without a compiler.

## Architecture notes & limitations

- **Chat history and accounts are the only persisted data** — online presence and
  in-progress calls are still live, in-memory-only state (as they should be; there's
  nothing to "persist" about who's online right now).
- **No reconnect-into-call recovery** — if your network drops mid-call, redial; presence
  and chat *do* reconnect automatically, an active call doesn't.
- **Mesh calling caps at 8 people** — every participant uploads to every other participant
  directly, so cost grows with room size. Real scale (dozens+) needs an SFU (mediasoup,
  LiveKit, etc.) — a meaningfully bigger project, out of scope here.
- **If you accept the same call on two devices under one account**, you join as two
  separate participants — there's no "answered elsewhere, stop ringing here" coordination
  across devices. A worthwhile future addition if multi-device calling matters a lot to you.
- **iOS**: the web app still works in Safari on iPhone/iPad, but there's no iOS app in this
  delivery — only Android was requested. The Fullscreen API (video call full-screen button)
  has limited support on iOS Safari specifically.
- **Message cap**: 2000 characters per message; each 1:1 conversation keeps its most recent
  200 messages (older ones roll off) to bound file size.
- **Single-instance only**: the JSON file store and in-memory presence/call-room maps
  assume one server process. If you ever scale to multiple instances, you'd need to move
  presence/signaling to something shared (e.g. Redis) — not needed at this app's scale.

## Project structure

```
.
├── server.js          # Express + Socket.IO: auth endpoints, Socket.IO auth middleware,
│                       # presence, chat, call-invite/ring layer, mesh call-room signaling
├── store.js             # JSON-file persistence for accounts + chat history (no native deps)
├── package.json
├── Dockerfile              # Koyeb builds this automatically — unchanged by this update
├── public/
│   ├── index.html            # All screens: login/signup, home (presence list), chat,
│   │                          # outgoing/incoming call, active call (audio or video), ended
│   ├── style.css               # Light WhatsApp-style chat/home UI + dark call UI
│   └── app.js                    # Auth/session, presence, chat, call-invite layer, and the
│                                   # mesh WebRTC engine (codec prefs, bitrate scaling, grid)
└── android/                          # Android Studio project — WebView wrapper client
    ├── app/
    │   ├── build.gradle                 # Set your Koyeb URL here (APP_URL)
    │   └── src/main/
    │       ├── AndroidManifest.xml         # Permissions, app entry point
    │       ├── java/.../MainActivity.kt      # WebView + camera/mic permission bridging
    │       └── res/                            # Layout, theme, launcher icon
    ├── build.gradle
    └── settings.gradle
```
