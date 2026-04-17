import { describe, it, expect } from "vitest";
import {
  signJWT,
  verifyJWT,
  makeSessionCookie,
  clearSessionCookie,
  getJWTFromRequest,
  resolveAuth,
  JWT_COOKIE_NAME,
} from "../src/auth.js";
import { MemoryStorage, createApiKey } from "../src/storage.js";

const SECRET = "test-secret-at-least-32-bytes-long-xx";

describe("JWT", () => {
  it("signs and verifies a token", async () => {
    const token = await signJWT({ email: "a@b.com", authMethod: "oauth" }, SECRET);
    const payload = await verifyJWT(token, SECRET);
    expect(payload).toMatchObject({ email: "a@b.com", authMethod: "oauth" });
  });

  it("rejects a token signed with a different secret", async () => {
    const token = await signJWT({ email: "a@b.com", authMethod: "oauth" }, SECRET);
    expect(await verifyJWT(token, "other-secret-xxxxxxxxxxxxxxxxxxxx")).toBeNull();
  });

  it("rejects malformed tokens", async () => {
    expect(await verifyJWT("not.a.jwt", SECRET)).toBeNull();
    expect(await verifyJWT("", SECRET)).toBeNull();
  });
});

describe("session cookie helpers", () => {
  it("makeSessionCookie includes Secure when requested", () => {
    const c = makeSessionCookie("tok", true);
    expect(c).toContain(`${JWT_COOKIE_NAME}=tok`);
    expect(c).toContain("HttpOnly");
    expect(c).toContain("SameSite=Lax");
    expect(c).toContain("Secure");
    expect(c).toContain("Max-Age=3600");
  });

  it("makeSessionCookie omits Secure when false", () => {
    expect(makeSessionCookie("tok", false)).not.toContain("Secure");
  });

  it("clearSessionCookie zeroes Max-Age", () => {
    expect(clearSessionCookie(true)).toContain("Max-Age=0");
  });
});

describe("getJWTFromRequest", () => {
  it("extracts token from cookie", () => {
    const req = new Request("https://x/", {
      headers: { cookie: `other=1; ${JWT_COOKIE_NAME}=abc.def.ghi; trailing=2` },
    });
    expect(getJWTFromRequest(req)).toBe("abc.def.ghi");
  });

  it("extracts token from Authorization Bearer", () => {
    const req = new Request("https://x/", {
      headers: { authorization: "Bearer tok-123" },
    });
    expect(getJWTFromRequest(req)).toBe("tok-123");
  });

  it("prefers cookie over Authorization header", () => {
    const req = new Request("https://x/", {
      headers: {
        cookie: `${JWT_COOKIE_NAME}=cookie-tok`,
        authorization: "Bearer bearer-tok",
      },
    });
    expect(getJWTFromRequest(req)).toBe("cookie-tok");
  });

  it("returns null when neither is present", () => {
    const req = new Request("https://x/");
    expect(getJWTFromRequest(req)).toBeNull();
  });
});

describe("resolveAuth", () => {
  it("resolves a valid API key", async () => {
    const storage = new MemoryStorage();
    const key = await createApiKey(storage, "u@example.com");
    const req = new Request("https://x/", { headers: { "x-api-token": key } });
    expect(await resolveAuth(req, storage, SECRET)).toEqual({
      email: "u@example.com",
      authMethod: "api_key",
    });
  });

  it("returns null for a bad API key and does NOT fall through to JWT", async () => {
    const storage = new MemoryStorage();
    const jwt = await signJWT({ email: "u@example.com", authMethod: "oauth" }, SECRET);
    const req = new Request("https://x/", {
      headers: {
        "x-api-token": "mcp_bogus",
        authorization: `Bearer ${jwt}`,
      },
    });
    expect(await resolveAuth(req, storage, SECRET)).toBeNull();
  });

  it("resolves a valid JWT when no API key header is present", async () => {
    const storage = new MemoryStorage();
    const jwt = await signJWT({ email: "u@example.com", authMethod: "oauth" }, SECRET);
    const req = new Request("https://x/", {
      headers: { authorization: `Bearer ${jwt}` },
    });
    expect(await resolveAuth(req, storage, SECRET)).toEqual({
      email: "u@example.com",
      authMethod: "oauth",
    });
  });

  it("returns null for an unauthenticated request", async () => {
    const storage = new MemoryStorage();
    const req = new Request("https://x/");
    expect(await resolveAuth(req, storage, SECRET)).toBeNull();
  });
});
