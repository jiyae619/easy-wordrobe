/**
 * StyleMax AI proxy.
 *
 * A thin, authenticated forwarder that keeps the Gemini API key OFF the client.
 * The browser sends a Firebase ID token (not an API key); this function verifies it,
 * enforces per-user and global usage limits, and forwards the request to the upstream model with the
 * real key held server-side in Secret Manager. Response bodies are passed straight back so
 * all parsing stays on the client — this stays a dumb, auditable proxy.
 */
import { onRequest } from "firebase-functions/v2/https";
import { defineInt, defineSecret, defineString } from "firebase-functions/params";
import * as logger from "firebase-functions/logger";
import { initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";

import {
  DEFAULT_MODEL,
  MAX_REQUEST_BYTES,
  checkLimits,
  sanitizePayload,
  utcDay,
  type LimitResult,
  type UserUsage,
} from "./limits";

initializeApp();

// Required secret (set with `firebase functions:secrets:set GEMINI_API_KEY`).
const GEMINI_API_KEY = defineSecret("GEMINI_API_KEY");

// Non-secret config (override via env / `firebase functions:config` or .env for functions).
// Comma-separated allowed browser origins, or "*" (safe here: every request also needs a valid
// Firebase ID token, and we use a Bearer token rather than cookies).
const ALLOWED_ORIGINS = defineString("ALLOWED_ORIGINS", { default: "*" });
// Max AI calls per user per rolling minute — a guardrail against runaway loops / abuse.
const RATE_LIMIT_PER_MIN = defineString("RATE_LIMIT_PER_MIN", { default: "30" });
// Comma-separated models the client may ask for. Add one here before changing VITE_GEMINI_MODEL.
const ALLOWED_MODELS = defineString("GEMINI_ALLOWED_MODELS", { default: DEFAULT_MODEL });
// Warm instances kept ready. 0 = scale to zero (every first call after ~15 idle minutes pays a
// cold start of roughly 1-4s before the model even starts). 1 removes that for ~$10/month at
// 1 vCPU / 512MiB idle pricing. Set AI_PROXY_MIN_INSTANCES=1 in functions/.env to opt in.
const MIN_INSTANCES = defineInt("AI_PROXY_MIN_INSTANCES", { default: 0 });

const UPSTREAM_TIMEOUT_MS = 30_000;

function resolveAllowedOrigin(requestOrigin: string | undefined): string {
  const configured = ALLOWED_ORIGINS.value().split(",").map((o) => o.trim()).filter(Boolean);
  if (configured.includes("*")) return "*";
  if (requestOrigin && configured.includes(requestOrigin)) return requestOrigin;
  return configured[0] ?? "*";
}

/**
 * Per-user (minute + day) and global (day) call limits, backed by Firestore so they hold across
 * instances. Both collections are outside users/{uid}, so firestore.rules denies clients.
 * Fails CLOSED: if usage cannot be counted, no paid call is made.
 */
async function consumeQuota(uid: string): Promise<LimitResult["blocked"] | "unavailable"> {
  const limit = Number.parseInt(RATE_LIMIT_PER_MIN.value(), 10) || 30;
  const now = Date.now();
  const db = getFirestore();
  const userRef = db.collection("aiRateLimits").doc(uid);
  const globalRef = db.collection("aiUsage").doc(utcDay(now));
  try {
    return await db.runTransaction(async (tx) => {
      const [userSnap, globalSnap] = await tx.getAll(userRef, globalRef);
      const result = checkLimits(
        userSnap.data() as UserUsage | undefined,
        (globalSnap.data()?.count as number | undefined) ?? 0,
        now,
        limit,
      );
      if (result.blocked) return result.blocked;
      tx.set(userRef, result.user);
      tx.set(globalRef, { count: result.globalCount });
      return null;
    });
  } catch (err) {
    logger.error("Rate-limit check failed; failing closed", { uid, err });
    return "unavailable";
  }
}

const LIMIT_MESSAGES = {
  minute: "Rate limit exceeded. Please slow down and try again.",
  day: "Daily AI limit reached. Please try again tomorrow.",
  global: "The AI service has reached its daily limit. Please try again tomorrow.",
};

async function forward(
  url: string,
  headers: Record<string, string>,
  body: string,
): Promise<{ status: number; text: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const response = await fetch(url, { method: "POST", headers, body, signal: controller.signal });
    return { status: response.status, text: await response.text() };
  } finally {
    clearTimeout(timer);
  }
}

export const aiProxy = onRequest(
  {
    secrets: [GEMINI_API_KEY],
    timeoutSeconds: 60,
    // The proxy is I/O bound (it waits on Gemini). With the old 256MiB default the instance got a
    // fractional vCPU, which forces concurrency 1: Today's parallel calls (weather line, stylist,
    // insights) each needed their own instance, i.e. their own cold start, and module load ran on
    // ~1/6 of a CPU. One full vCPU allows request concurrency, so one warm instance serves them all.
    memory: "512MiB",
    cpu: 1,
    concurrency: 40,
    minInstances: MIN_INSTANCES,
    maxInstances: 10,
  },
  async (req, res) => {
    // --- CORS ---
    res.set("Access-Control-Allow-Origin", resolveAllowedOrigin(req.headers.origin));
    res.set("Vary", "Origin");
    res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Authorization, Content-Type");
    res.set("Access-Control-Max-Age", "3600");

    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "POST") {
      res.status(405).json({ error: "Method not allowed" });
      return;
    }

    // --- 1. Verify the Firebase ID token ---
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? "");
    if (!bearer) {
      res.status(401).json({ error: "Missing bearer token" });
      return;
    }
    let uid: string;
    try {
      uid = (await getAuth().verifyIdToken(bearer[1])).uid;
    } catch {
      res.status(401).json({ error: "Invalid or expired token" });
      return;
    }

    // --- 2. Validate size, target, model and payload (rejected requests use no quota) ---
    if ((req.rawBody?.length ?? 0) > MAX_REQUEST_BYTES) {
      res.status(413).json({ error: "Request is too large" });
      return;
    }
    const body = (req.body ?? {}) as { target?: string; payload?: unknown; model?: string };
    if (body.target !== "gemini") {
      res.status(400).json({ error: "Unknown target. Expected 'gemini'." });
      return;
    }
    const model = typeof body.model === "string" && body.model ? body.model : DEFAULT_MODEL;
    if (!ALLOWED_MODELS.value().split(",").map((m) => m.trim()).includes(model)) {
      res.status(400).json({ error: "Model not allowed" });
      return;
    }
    const payload = sanitizePayload(body.payload);
    if (!payload) {
      res.status(400).json({ error: "Invalid payload" });
      return;
    }

    // --- 3. Usage limits ---
    const blocked = await consumeQuota(uid);
    if (blocked === "unavailable") {
      res.status(503).json({ error: "AI service is temporarily unavailable. Please try again." });
      return;
    }
    if (blocked) {
      res.status(429).json({ error: LIMIT_MESSAGES[blocked] });
      return;
    }

    // --- 4. Forward to the upstream model ---
    try {
      const key = GEMINI_API_KEY.value();
      if (!key) {
        res.status(502).json({ error: "Gemini is not configured on the server" });
        return;
      }
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
      const upstream = await forward(
        url,
        { "Content-Type": "application/json", "x-goog-api-key": key },
        JSON.stringify(payload),
      );
      res.status(upstream.status).type("application/json").send(upstream.text);
    } catch (err) {
      const timedOut = err instanceof DOMException && err.name === "AbortError";
      logger.error("Upstream forward failed", { target: body.target, timedOut, err });
      res.status(timedOut ? 504 : 502).json({ error: "Upstream request failed" });
    }
  },
);
