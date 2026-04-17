import { describe, it, expect } from "vitest";
import {
  MemoryStorage,
  getTokens,
  saveTokens,
  getUserInfoFromStorage,
  saveUserInfo,
  generateApiKey,
  createApiKey,
  getApiKeyEmail,
  getUserApiKey,
  revokeApiKey,
} from "../src/storage.js";

describe("MemoryStorage", () => {
  it("round-trips values", async () => {
    const s = new MemoryStorage();
    await s.put("k", "v");
    expect(await s.get("k")).toBe("v");
  });

  it("returns null for missing keys", async () => {
    expect(await new MemoryStorage().get("missing")).toBeNull();
  });

  it("honours expirationTtl", async () => {
    const s = new MemoryStorage();
    await s.put("k", "v", { expirationTtl: 1 });
    expect(await s.get("k")).toBe("v");
    // Fake time by overriding Date.now temporarily
    const realNow = Date.now;
    Date.now = () => realNow() + 2000;
    try {
      expect(await s.get("k")).toBeNull();
    } finally {
      Date.now = realNow;
    }
  });

  it("deletes keys", async () => {
    const s = new MemoryStorage();
    await s.put("k", "v");
    await s.delete("k");
    expect(await s.get("k")).toBeNull();
  });

  it("lists by prefix", async () => {
    const s = new MemoryStorage();
    await s.put("a:1", "x");
    await s.put("a:2", "x");
    await s.put("b:1", "x");
    const { keys } = await s.list({ prefix: "a:" });
    expect(keys.map((k) => k.name).sort()).toEqual(["a:1", "a:2"]);
  });
});

describe("token + user-info helpers", () => {
  it("saves and retrieves tokens", async () => {
    const s = new MemoryStorage();
    const tokens = {
      access_token: "a",
      refresh_token: "r",
      expires_in: 3600,
      expiry_date: 12345,
      token_type: "Bearer",
    };
    await saveTokens(s, "u@x", tokens);
    expect(await getTokens(s, "u@x")).toEqual(tokens);
  });

  it("returns null when no tokens stored", async () => {
    expect(await getTokens(new MemoryStorage(), "missing@x")).toBeNull();
  });

  it("saves and retrieves user info", async () => {
    const s = new MemoryStorage();
    const info = { id: "1", email: "u@x", name: "U", verified_email: true };
    await saveUserInfo(s, "u@x", info);
    expect(await getUserInfoFromStorage(s, "u@x")).toEqual(info);
  });
});

describe("API key lifecycle", () => {
  it("generateApiKey produces mcp_-prefixed 64-hex keys", () => {
    const key = generateApiKey();
    expect(key).toMatch(/^mcp_[0-9a-f]{64}$/);
  });

  it("generateApiKey returns unique values", () => {
    expect(generateApiKey()).not.toBe(generateApiKey());
  });

  it("createApiKey stores both directions", async () => {
    const s = new MemoryStorage();
    const key = await createApiKey(s, "u@x");
    expect(await getApiKeyEmail(s, key)).toBe("u@x");
    expect(await getUserApiKey(s, "u@x")).toBe(key);
  });

  it("createApiKey revokes the previous key for the same user", async () => {
    const s = new MemoryStorage();
    const k1 = await createApiKey(s, "u@x");
    const k2 = await createApiKey(s, "u@x");
    expect(k1).not.toBe(k2);
    expect(await getApiKeyEmail(s, k1)).toBeNull();
    expect(await getApiKeyEmail(s, k2)).toBe("u@x");
  });

  it("getApiKeyEmail returns null for unknown keys", async () => {
    expect(await getApiKeyEmail(new MemoryStorage(), "mcp_nope")).toBeNull();
  });

  it("getApiKeyEmail updates lastUsedAt", async () => {
    const s = new MemoryStorage();
    const key = await createApiKey(s, "u@x");
    await getApiKeyEmail(s, key);
    // Peek at raw storage to confirm lastUsedAt was written
    const raw = await s.get(`api-key-lookup:${key}`);
    expect(raw).not.toBeNull();
    const parsed = JSON.parse(raw!);
    expect(typeof parsed.lastUsedAt).toBe("number");
  });

  it("revokeApiKey removes an existing key and returns true", async () => {
    const s = new MemoryStorage();
    const key = await createApiKey(s, "u@x");
    expect(await revokeApiKey(s, key)).toBe(true);
    expect(await getApiKeyEmail(s, key)).toBeNull();
  });

  it("revokeApiKey returns false for unknown keys", async () => {
    expect(await revokeApiKey(new MemoryStorage(), "mcp_nope")).toBe(false);
  });
});
