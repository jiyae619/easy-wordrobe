/**
 * Spend and abuse limits for aiProxy. Pure (no Firebase imports) so they can be unit tested.
 */

export const DEFAULT_MODEL = "gemini-3.5-flash-lite";

// The scanner sends camera photos unshrunk, so this stays at Gemini's inline request limit.
export const MAX_REQUEST_BYTES = 20 * 1024 * 1024;
// Text is what an abuser can inflate cheaply; the app's prompts are far below this.
export const MAX_TEXT_CHARS = 200_000;
export const MAX_IMAGES = 1;
export const MAX_OUTPUT_TOKENS = 2048; // the app asks for at most 1024

// Daily caps reset at 00:00 UTC.
export const USER_DAILY_LIMIT = 300; // room for a 100+ photo first upload
export const GLOBAL_DAILY_LIMIT = 3000;
export const RATE_WINDOW_MS = 60_000;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Rebuilds the client's generateContent body from the fields the app uses, so tools,
 * cachedContent, file URIs, candidateCount etc. never reach Gemini. Null = reject.
 */
export function sanitizePayload(payload: unknown): Record<string, unknown> | null {
  if (!isObject(payload) || !Array.isArray(payload.contents) || payload.contents.length !== 1) return null;
  const content: unknown = payload.contents[0];
  if (!isObject(content) || !Array.isArray(content.parts) || content.parts.length === 0) return null;

  let textChars = 0;
  let images = 0;
  const parts: unknown[] = [];
  for (const part of content.parts as unknown[]) {
    if (!isObject(part) || Object.keys(part).length !== 1) return null;
    if (typeof part.text === "string") {
      textChars += part.text.length;
      parts.push({ text: part.text });
    } else if (isObject(part.inline_data)) {
      const { mime_type, data } = part.inline_data;
      if (typeof mime_type !== "string" || !mime_type.startsWith("image/") || typeof data !== "string") return null;
      images += 1;
      parts.push({ inline_data: { mime_type, data } });
    } else {
      return null;
    }
  }
  if (textChars > MAX_TEXT_CHARS || images > MAX_IMAGES) return null;

  const config = isObject(payload.generationConfig) ? payload.generationConfig : {};
  const { temperature, maxOutputTokens, responseMimeType, thinkingConfig } = config;
  const generationConfig: Record<string, unknown> = {
    maxOutputTokens:
      typeof maxOutputTokens === "number" && maxOutputTokens > 0
        ? Math.min(maxOutputTokens, MAX_OUTPUT_TOKENS)
        : MAX_OUTPUT_TOKENS,
  };
  if (typeof temperature === "number") generationConfig.temperature = temperature;
  if (typeof responseMimeType === "string") generationConfig.responseMimeType = responseMimeType;
  if (isObject(thinkingConfig)) {
    const { thinkingLevel, thinkingBudget } = thinkingConfig;
    generationConfig.thinkingConfig = { thinkingLevel, thinkingBudget };
  }

  return { contents: [{ parts }], generationConfig };
}

export type UserUsage = { windowStart?: number; count?: number; day?: string; dayCount?: number };
export type LimitResult =
  | { blocked: "minute" | "day" | "global" }
  | { blocked: null; user: Required<UserUsage>; globalCount: number };

export const utcDay = (now: number): string => new Date(now).toISOString().slice(0, 10);

/** Decides one call against all three limits and returns the counters to store if allowed. */
export function checkLimits(
  user: UserUsage | undefined,
  globalCount: number,
  now: number,
  perMinute: number,
): LimitResult {
  const day = utcDay(now);
  const newWindow = now - (user?.windowStart ?? 0) >= RATE_WINDOW_MS;
  const count = newWindow ? 0 : user?.count ?? 0;
  const dayCount = user?.day === day ? user.dayCount ?? 0 : 0;

  if (count >= perMinute) return { blocked: "minute" };
  if (dayCount >= USER_DAILY_LIMIT) return { blocked: "day" };
  if (globalCount >= GLOBAL_DAILY_LIMIT) return { blocked: "global" };

  return {
    blocked: null,
    user: {
      windowStart: newWindow ? now : (user?.windowStart as number),
      count: count + 1,
      day,
      dayCount: dayCount + 1,
    },
    globalCount: globalCount + 1,
  };
}
