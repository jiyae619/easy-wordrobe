# Stylemax — AI Fashion Companion

> Turn closet chaos into curated confidence. Stylemax is a mobile-first AI app that photographs your clothes, understands your mood and the weather, and suggests outfits from your actual wardrobe — powered by three Google Gemini agents.

**Live Demo:** https://easy-wardrobe-f10c6.web.app
**AI Agent Deep Dive:** [AGENTS.md](AGENTS.md)  
**System Architecture:** [ARCHITECTURE.md](ARCHITECTURE.md)

---

## The Problem

People own far more clothes than they wear, and still stand at the closet each morning asking "what should I wear?" The choice is harder with changing weather, a different mood each day, and no memory of what they wore last week.

**Working hypothesis (not yet measured):** if getting dressed takes one swipe instead of a closet search, people will wear a larger share of what they own. Stylemax does not yet have user data to confirm this. The metric to test it with is the share of the wardrobe worn in 30 days.

---

## How It Works

Stylemax uses **three specialized AI agents**, all powered by Google Gemini 3.5 Flash-Lite via the `aiProxy` Cloud Function. They are not a fixed pipeline: Intake and Behavioral run on their own, and the Stylist uses wear history computed in code.

```
 IntakeAgent      ← On each photo: category, subcategory (incl. material), color, season, mood tags
       │
       ▼
 Firestore + Storage ← Item saved to the user's cloud wardrobe
       │
       ▼
 StylistAgent     ← Wardrobe + weather + chosen mood + wear priorities → 3 looks to swipe
       │
       ▼  "Wear it" logs the outfit
 BehavioralAgent  ← 21-day wear history → Style Log nudges (analytics are computed in code)
```

Mood and weather fit are scored in code against rule tables ([docs/STYLE_RULES.md](docs/STYLE_RULES.md)), so pieces that clash with the mood or the weather never reach the model. A small fourth call writes the one-line weather greeting on Today.

See [AGENTS.md](AGENTS.md) for a detailed breakdown of each agent's inputs, outputs, and design decisions.

---

## Features

- **Starter closet** — New users swipe through common staples and keep the ones they own, so the app is useful before any photos are taken.
- **Scan** — Photograph clothes and shoes, several pieces per photo or several photos at once. AI fills in category, color, season and mood tags for one review before adding.
- **Today** — Pick a mood (Professional, Casual or Special day) and swipe through three looks built for today's weather: right to wear, left to skip, up to tweak. 👍 / 👎 rate a look without deciding on it, with optional reasons after a 👎. **Tweak** shows one hanger rail per slot; lock pieces and **Spin** for the rest.
- **Closet** — Every category on its own rail. Tag a piece "Wear more" and the stylist will work it in.
- **Style Log** — A wear calendar with a logging streak, most and least worn pieces, and AI nudges about what has been sitting unworn. Forgotten days can be logged afterwards.
- **Firebase Auth** — Email/password and Google sign-in. All data is user-scoped and isolated.
- **Weather** — US National Weather Service, from your location or a chosen US city. Outside the US, looks are built without weather.

---

## Who It's For

**Busy Professional (22–35)** — Juggles work and social life, wants to look put-together in under 30 seconds each morning, and keeps defaulting to the same few pieces. This persona is an assumption that has not yet been checked with user interviews.

---

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Frontend | React 19, TypeScript, Vite, Tailwind CSS 4, React Router 7 |
| State | React Context API |
| AI | Google Gemini 3.5 Flash-Lite, via the `aiProxy` Cloud Function |
| Auth | Firebase Authentication (Email + Google OAuth) |
| Database | Cloud Firestore |
| Storage | Firebase Cloud Storage |
| Weather | National Weather Service API (free, no key required, US only) |
| Deployment | Firebase Hosting |

---

## Project History

Stylemax was originally built for an **AWS hackathon**: the frontend was hosted on **AWS Amplify** and all three agents ran on **Amazon Nova 2 Lite via AWS Bedrock**.

After the AWS account was suspended (Oct 2026), the app moved to **Firebase Hosting** and **Google Gemini 3.5 Flash-Lite**. Firebase Auth, Firestore, Storage and the `aiProxy` Cloud Function were already on Google, so they didn't change.

- The hackathon version is preserved on the branch [`aws-hackathon`](https://github.com/jiyae619/easy-wordrobe/tree/aws-hackathon) (Amplify config `amplify.yml` / `customHttp.yml`, Bedrock proxy route).
- The Nova adapter (`src/services/vision/novaProvider.ts`, `bedrockClient.ts`) is kept in the client for reference.
- The original Nova vs Gemini 2.5 Flash intake benchmark is kept in `scripts/eval/last-report.md`.

---

## Project Structure

```
src/
├── services/agents/    # IntakeAgent, StylistAgent, BehavioralAgent, WeatherAgent; moodFit, weatherFit scoring
├── services/vision/    # Model providers (Gemini; legacy Nova adapter) and providerRegistry
├── services/           # aiProxyClient, firebaseConfig, firestoreService, storageService, weatherService
├── data/               # Mood and weather rule tables, moods, color palette, starter catalog
├── context/            # AuthContext, WardrobeContext (global state)
├── pages/              # Today, Wardrobe (Closet), Insights (Style Log), Login
├── components/         # today/, closet/, upload/, insights/, onboarding/, mood/, …
├── hooks/              # useStylistLooks, useTodayWeather, useMood, useLocation, …
└── types/              # TypeScript interfaces (ClothingItem, OutfitSuggestion, UserInsight, WearRecord)
functions/              # aiProxy Cloud Function (holds the Gemini key)
scripts/eval/           # Intake model eval harness and reports
```

---

## Quick Start

### Prerequisites

- Node.js 18+
- A Gemini API key (Google AI Studio), stored as a Cloud Functions secret
- Firebase project (Auth, Firestore, Cloud Storage)

### Install

```bash
git clone https://github.com/jiyae619/easy-wordrobe.git
cd easy-wordrobe
npm install
```

### Environment Variables

Copy the example and fill in your credentials:

```bash
cp .env.example .env
```

```env
VITE_AI_PROXY_URL=https://your-aiproxy-url
VITE_VISION_PROVIDER=gemini
VITE_GEMINI_MODEL=gemini-3.5-flash-lite

VITE_FIREBASE_API_KEY=your-firebase-api-key
VITE_FIREBASE_AUTH_DOMAIN=your-project.firebaseapp.com
VITE_FIREBASE_PROJECT_ID=your-project-id
VITE_FIREBASE_STORAGE_BUCKET=your-project.firebasestorage.app
VITE_FIREBASE_MESSAGING_SENDER_ID=your-sender-id
VITE_FIREBASE_APP_ID=your-app-id
```

Never commit `.env` — it is gitignored. See [SECURITY.md](SECURITY.md) for key rotation guidance.

### Run

```bash
npm run dev        # http://localhost:5173
npm run build      # production build
npm run preview    # preview production build
npm run lint       # ESLint
npx vitest run     # unit tests
npm run test:agents        # agent quality tests
npm run eval:stylist       # Stylist eval (rules baseline; + AI with GEMINI_API_KEY)
npm run feedback:report    # what real users do with suggested looks (needs Firestore access)
npm run docs:style-rules   # regenerate docs/STYLE_RULES.md
```

### Deploy (Firebase Hosting)

Vite bakes `VITE_*` values in at build time, so put the production values in `.env.production`
(gitignored) first. `firebase.json` runs the build before upload.

```bash
firebase use --add                  # once: pick the project in VITE_FIREBASE_PROJECT_ID
firebase deploy --only hosting      # → https://<project-id>.web.app
firebase deploy --only functions    # AI proxy, see functions/README.md
```

#### Automatic deploys from the `production` branch

`.github/workflows/deploy-production.yml` deploys on every push to `production`: Hosting always, and the
`aiProxy` function only when `functions/` changed (or when run manually from the Actions tab with
"Also deploy the aiProxy function").

One-time setup:

1. **Service account:** Google Cloud Console → IAM & Admin → Service Accounts → *Create*. Grant
   **Firebase Admin**, **Cloud Functions Admin**, **Service Account User** and **Secret Manager Viewer**.
   Then open it → *Keys* → *Add key* → JSON, and download the file.
2. **GitHub → Settings → Secrets and variables → Actions:**
   - *Secrets* tab: `FIREBASE_SERVICE_ACCOUNT` = the full contents of that JSON file. Delete the
     downloaded file afterwards.
   - *Variables* tab: `FIREBASE_PROJECT_ID`, plus the same `VITE_*` values as `.env.production`.
3. Create the branch from `master` and push:
   `git checkout master && git pull && git checkout -b production && git push -u origin production`

To ship afterwards: merge into `master`, then `git checkout production && git merge master && git push`.

---

## Want to explore without your own wardrobe?

Sign up and the starter picker opens: swipe through common staples and keep the ones you own (pick every color you have). Each kept card becomes a real wardrobe item with a catalog photo, so Today can style looks right away. Replace them with your own photos later.

---

## Further Reading

| Document | What's Inside |
|----------|--------------|
| [AGENTS.md](AGENTS.md) | How the three AI agents work, their prompts, inputs/outputs, and trade-offs |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Full system architecture: data flows, Firestore schema, component hierarchy, TypeScript types |
| [docs/STYLE_RULES.md](docs/STYLE_RULES.md) | Every mood and weather rule, generated from the code |
| [DESIGN_CONCEPTS.md](DESIGN_CONCEPTS.md) | The three UI directions explored and the one chosen |
| [scripts/eval/](scripts/eval/) | Intake model eval: harness and reports |
| [AGENTS.md → Measuring the Stylist](AGENTS.md#measuring-the-stylist) | Stylist eval (offline) and the in-app 👍/👎 feedback loop |
| [SECURITY.md](SECURITY.md) | API key management and rotation policy |

---

## License

MIT
