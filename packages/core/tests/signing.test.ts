import { describe, expect, it } from "vitest";

import { newId } from "../src/db/ids";
import { decryptSecret, encryptSecret, newWebhookSecret, signPayload, verifySignature } from "../src/webhooks/signing";
import { assertWebhookUrlSafe } from "../src/webhooks/url-safety";

describe("webhook signing", () => {
  const secret = newWebhookSecret();
  const body = JSON.stringify({ type: "notes.events", events: [] });

  it("verifies its own signature and refuses tampering, other secrets and replays", () => {
    const header = signPayload(secret, body);
    expect(verifySignature(secret, body, header)).toBe(true);
    expect(verifySignature(secret, `${body} `, header)).toBe(false);
    expect(verifySignature(newWebhookSecret(), body, header)).toBe(false);
    const old = signPayload(secret, body, Math.floor(Date.now() / 1000) - 3600);
    expect(verifySignature(secret, body, old)).toBe(false);
    expect(verifySignature(secret, body, "garbage")).toBe(false);
  });

  it("round-trips stored secrets", () => {
    const stored = encryptSecret(secret);
    expect(stored).not.toContain(secret);
    expect(decryptSecret(stored)).toBe(secret);
  });
});

describe("webhook URL safety", () => {
  const publicResolver = async () => ["93.184.216.34"];
  it("accepts a public https URL", async () => {
    await expect(assertWebhookUrlSafe("https://example.com/hook", { allowPrivate: false, resolve: publicResolver })).resolves.toBeInstanceOf(URL);
  });
  it.each(["http://example.com/hook", "https://localhost/hook", "https://user:pw@example.com/", "https://169.254.169.254/latest"])("refuses %s", async (url) => {
    await expect(assertWebhookUrlSafe(url, { allowPrivate: false, resolve: publicResolver })).rejects.toThrow();
  });
  it("refuses a name that resolves to a private address", async () => {
    await expect(assertWebhookUrlSafe("https://sneaky.example/", { allowPrivate: false, resolve: async () => ["10.0.0.5"] })).rejects.toThrow();
  });
});

describe("ids", () => {
  it("are prefixed base32", () => {
    expect(newId("n")).toMatch(/^n_[0-9a-hjkmnp-tv-z]{12}$/);
    expect(() => newId("Bad")).toThrow();
  });
});
