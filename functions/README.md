# StyleMax AI Proxy (Firebase Cloud Functions)

`aiProxy` is an authenticated forwarder that keeps the Gemini API key **off the client**.
The browser sends a **Firebase ID token** (not an API key); the function verifies it, enforces a
per-user rate limit, and forwards the request to the upstream model with the real key held in
Secret Manager.

```
browser ──(Firebase ID token + generateContent payload)──▶ aiProxy ──(server-side key)──▶ Gemini
```

## One-time setup

You need the Blaze plan (pay-as-you-go — expected cost is ~$0 at early scale) and the Firebase CLI.

```bash
# from the repo root
firebase login
firebase use --add            # select your Firebase project (the one in VITE_FIREBASE_PROJECT_ID)

cd functions && npm install && cd ..

# Store the model key as a secret (NOT in any VITE_ / .env client var):
firebase functions:secrets:set GEMINI_API_KEY      # Google AI Studio key
```

The proxy no longer forwards to AWS Bedrock (the AWS account is gone), so no Bedrock secret is needed.

Optional non-secret config (defaults shown) can be set as function env vars in
`functions/.env` or via the console:

```
ALLOWED_ORIGINS=*          # tighten to your app origin(s), comma-separated, in production
RATE_LIMIT_PER_MIN=30      # max AI calls per user per rolling minute
AI_PROXY_MIN_INSTANCES=0   # 1 keeps one instance warm (no cold start on Today; ~$10/month)
```

### Latency

Each instance gets 1 vCPU and serves up to 40 requests at once (the proxy only waits on Gemini),
so one warm instance covers a user's parallel calls. With `AI_PROXY_MIN_INSTANCES=0` the first call
after the function scales to zero pays a cold start (about 1-4s); set it to `1` to remove that.

## Deploy

```bash
firebase deploy --only functions
```

The deploy prints the function URL, e.g.
`https://aiproxy-abc123-uc.a.run.app` (or `https://us-central1-<project>.cloudfunctions.net/aiProxy`).

**Copy that URL into the frontend env** as `VITE_AI_PROXY_URL` (your local `.env` /
`.env.production`), then rebuild the frontend. Without it, the app shows a clear
"AI service not configured" error instead of calling any model.

## Guardrails

- **Auth:** every call requires a valid Firebase ID token (`verifyIdToken`). No token → 401.
- **Limits** (`src/limits.ts`): `RATE_LIMIT_PER_MIN` calls per user per minute, 300 per user per day and
  3,000 per day across everyone (UTC) → 429. If the Firestore counters fail, the call is refused (503).
- **Allowed models and size:** only `GEMINI_ALLOWED_MODELS`; one image, 20 MB and 2,048 output tokens at
  most per request.
- **Budget alarm (recommended):** set a Google Cloud billing budget + alert so a runaway client
  can never surprise you. `maxInstances` is capped at 10 as a second backstop.

## Local development

```bash
cd functions && npm run serve      # emulates the function; point VITE_AI_PROXY_URL at the emulator URL
```
