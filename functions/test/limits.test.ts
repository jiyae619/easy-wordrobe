import { describe, expect, it } from "vitest";
import {
  GLOBAL_DAILY_LIMIT,
  MAX_OUTPUT_TOKENS,
  MAX_TEXT_CHARS,
  USER_DAILY_LIMIT,
  checkLimits,
  sanitizePayload,
  utcDay,
} from "../src/limits";

const image = { inline_data: { mime_type: "image/jpeg", data: "abc" } };
const body = (parts: unknown[], extra: Record<string, unknown> = {}) => ({ contents: [{ parts }], ...extra });

describe("sanitizePayload", () => {
  it("keeps the app's intake request unchanged", () => {
    const request = body([image, { text: "describe" }], {
      generationConfig: { temperature: 0.2, maxOutputTokens: 1024, responseMimeType: "application/json" },
    });
    expect(sanitizePayload(request)).toEqual(request);
  });

  it("keeps the text agents' thinking level", () => {
    const request = body([{ text: "style me" }], {
      generationConfig: { maxOutputTokens: 1000, thinkingConfig: { thinkingLevel: "minimal" } },
    });
    expect(sanitizePayload(request)).toEqual(request);
  });

  it("drops fields that cost extra and caps output", () => {
    const clean = sanitizePayload(
      body([{ text: "hi" }], {
        tools: [{ google_search: {} }],
        generationConfig: { maxOutputTokens: 65536, candidateCount: 8 },
      }),
    );
    expect(clean).toEqual(body([{ text: "hi" }], { generationConfig: { maxOutputTokens: MAX_OUTPUT_TOKENS } }));
  });

  it("rejects oversized text, extra images, remote files and extra turns", () => {
    expect(sanitizePayload(body([{ text: "x".repeat(MAX_TEXT_CHARS + 1) }]))).toBeNull();
    expect(sanitizePayload(body([image, image]))).toBeNull();
    expect(sanitizePayload(body([{ file_data: { file_uri: "https://example.com/a" } }]))).toBeNull();
    expect(sanitizePayload({ contents: [{ parts: [image] }, { parts: [image] }] })).toBeNull();
    expect(sanitizePayload(undefined)).toBeNull();
  });
});

describe("checkLimits", () => {
  const now = Date.UTC(2030, 0, 2, 12);
  const today = utcDay(now);

  it("allows a first call and counts it everywhere", () => {
    expect(checkLimits(undefined, 0, now, 30)).toEqual({
      blocked: null,
      user: { windowStart: now, count: 1, day: today, dayCount: 1 },
      globalCount: 1,
    });
  });

  it("blocks on the minute, user-day and global limits", () => {
    expect(checkLimits({ windowStart: now, count: 30 }, 0, now, 30).blocked).toBe("minute");
    expect(checkLimits({ day: today, dayCount: USER_DAILY_LIMIT }, 0, now, 30).blocked).toBe("day");
    expect(checkLimits(undefined, GLOBAL_DAILY_LIMIT, now, 30).blocked).toBe("global");
  });

  it("starts the daily count again the next day", () => {
    const result = checkLimits({ day: "2030-01-01", dayCount: USER_DAILY_LIMIT }, 0, now, 30);
    expect(result.blocked).toBeNull();
  });
});
