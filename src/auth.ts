import { SignJWT, jwtVerify } from "jose";
import type { JWTPayload } from "./types.js";
import type { Storage } from "./storage.js";
import { getApiKeyEmail } from "./storage.js";

// ─── JWT ──────────────────────────────────────────────────────────────────────

const JWT_ALGORITHM = "HS256";
const JWT_EXPIRY = "1h";

function jwtSecretKey(secret: string): Uint8Array {
  return new TextEncoder().encode(secret);
}

export async function signJWT(payload: JWTPayload, secret: string): Promise<string> {
  return new SignJWT({ email: payload.email, authMethod: payload.authMethod })
    .setProtectedHeader({ alg: JWT_ALGORITHM })
    .setIssuedAt()
    .setExpirationTime(JWT_EXPIRY)
    .sign(jwtSecretKey(secret));
}

export async function verifyJWT(token: string, secret: string): Promise<JWTPayload | null> {
  try {
    const { payload } = await jwtVerify(token, jwtSecretKey(secret));
    if (typeof payload.email !== "string" || typeof payload.authMethod !== "string") {
      return null;
    }
    return {
      email: payload.email,
      authMethod: payload.authMethod as "oauth" | "api_key",
      iat: payload.iat,
      exp: payload.exp,
    };
  } catch {
    return null;
  }
}

// ─── Cookie helpers ───────────────────────────────────────────────────────────

export const JWT_COOKIE_NAME = "mcp_session";

export function makeSessionCookie(token: string, secure: boolean): string {
  const parts = [
    `${JWT_COOKIE_NAME}=${token}`,
    "HttpOnly",
    "SameSite=Lax",
    "Path=/",
    "Max-Age=3600",
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function clearSessionCookie(secure: boolean): string {
  const parts = [
    `${JWT_COOKIE_NAME}=`,
    "HttpOnly",
    "SameSite=Lax",
    "Path=/",
    "Max-Age=0",
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function getJWTFromRequest(request: Request): string | null {
  // 1. Check Cookie header
  const cookieHeader = request.headers.get("cookie") ?? "";
  for (const part of cookieHeader.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === JWT_COOKIE_NAME) return rest.join("=");
  }
  // 2. Check Authorization: Bearer <token>
  const auth = request.headers.get("authorization");
  if (auth?.startsWith("Bearer ")) return auth.slice(7);
  return null;
}

// ─── Auth resolution ──────────────────────────────────────────────────────────
//
// Returns the authenticated user info or null if the request is unauthenticated.
// Checks (in order):
//   1. X-API-Token header → KV lookup
//   2. JWT cookie or Authorization Bearer header

export async function resolveAuth(
  request: Request,
  storage: Storage,
  jwtSecret: string
): Promise<{ email: string; authMethod: "oauth" | "api_key" } | null> {
  // API key takes priority — useful for programmatic / agent access
  const apiToken = request.headers.get("x-api-token");
  if (apiToken) {
    const email = await getApiKeyEmail(storage, apiToken);
    if (email) return { email, authMethod: "api_key" };
    return null; // Bad key → don't fall through to JWT
  }

  // JWT (cookie or Authorization header)
  const token = getJWTFromRequest(request);
  if (token) {
    const payload = await verifyJWT(token, jwtSecret);
    if (payload) return { email: payload.email, authMethod: payload.authMethod };
  }

  return null;
}
