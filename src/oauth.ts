import type { Hono } from "hono";
import type { Env } from "./env.js";
import type { Storage } from "./storage.js";
import { saveTokens, saveUserInfo } from "./storage.js";
import { signJWT, makeSessionCookie } from "./auth.js";
import type { GoogleTokens, GoogleUserInfo } from "./types.js";

// ─── Constants ────────────────────────────────────────────────────────────────

const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO_URL = "https://www.googleapis.com/oauth2/v2/userinfo";

// Minimal scopes for identity. Add more here (e.g. gmail, calendar) when extending.
const GOOGLE_SCOPES = [
  "openid",
  "email",
  "profile",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
].join(" ");

// ─── HTML helpers ──────────────────────────────────────────────────────────────

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function page(title: string, body: string): string {
  return `<!DOCTYPE html>
<html><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} — mcp-authed</title>
<style>
  body{font-family:system-ui,sans-serif;max-width:480px;margin:80px auto;padding:0 20px;color:#333}
  h1{font-size:1.4em}a{color:#2563eb}
  pre{background:#f5f5f5;padding:12px;border-radius:6px;overflow-x:auto;font-size:0.85em}
  .btn{display:inline-block;padding:9px 18px;background:#2563eb;color:#fff;border-radius:6px;text-decoration:none;font-size:0.9em}
</style>
</head><body><h1>${title}</h1>${body}</body></html>`;
}

// ─── OAuth route registration ──────────────────────────────────────────────────
//
// Call this once at startup to register:
//   GET  /oauth/authorize  — redirect to Google
//   GET  /oauth/callback   — exchange code, store tokens, set JWT cookie

export function registerOAuthRoutes(
  app: Hono<{ Bindings: Env }>,
  tokensStorage: Storage,
  stateStorage: Storage
): void {
  // GET /oauth/authorize
  app.get("/oauth/authorize", async (c) => {
    const state = crypto.randomUUID();

    // Store state for CSRF protection (10 min TTL)
    await stateStorage.put(`oauth:state:${state}`, "pending", { expirationTtl: 600 });

    const redirectUri = buildCallbackUrl(c.req.url);
    const url = new URL(GOOGLE_AUTH_URL);
    url.searchParams.set("client_id", c.env.GOOGLE_CLIENT_ID);
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", GOOGLE_SCOPES);
    url.searchParams.set("state", state);
    url.searchParams.set("access_type", "offline");
    url.searchParams.set("prompt", "consent");

    if (c.env.ALLOWED_DOMAIN) {
      url.searchParams.set("hd", c.env.ALLOWED_DOMAIN);
    }

    return c.redirect(url.toString(), 302);
  });

  // GET /oauth/callback
  app.get("/oauth/callback", async (c) => {
    const code = c.req.query("code");
    const state = c.req.query("state");
    const error = c.req.query("error");

    if (error) {
      return c.html(
        page("Authorization Failed", `<p>Google returned an error: <strong>${escapeHtml(error)}</strong></p><p><a href="/oauth/authorize">Try again</a></p>`),
        400
      );
    }

    if (!code || !state) {
      return c.html(
        page("Error", "<p>Missing code or state parameter.</p><p><a href='/oauth/authorize'>Try again</a></p>"),
        400
      );
    }

    // Verify CSRF state
    const stored = await stateStorage.get(`oauth:state:${state}`);
    if (!stored) {
      return c.html(
        page("Error", "<p>Invalid or expired state. Please try again.</p><p><a href='/oauth/authorize'>Try again</a></p>"),
        400
      );
    }
    await stateStorage.delete(`oauth:state:${state}`);

    // Exchange auth code for tokens
    const redirectUri = buildCallbackUrl(c.req.url);
    const tokenRes = await fetch(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: c.env.GOOGLE_CLIENT_ID,
        client_secret: c.env.GOOGLE_CLIENT_SECRET,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
      }),
    });

    if (!tokenRes.ok) {
      const text = await tokenRes.text();
      return c.html(
        page("Token Exchange Failed", `<p>Could not exchange authorization code.</p><pre>${escapeHtml(text)}</pre><p><a href='/oauth/authorize'>Try again</a></p>`),
        500
      );
    }

    const rawTokens = (await tokenRes.json()) as {
      access_token: string;
      refresh_token?: string;
      expires_in: number;
      token_type: string;
    };

    if (!rawTokens.refresh_token) {
      return c.html(
        page(
          "No Refresh Token",
          `<p>Google did not return a refresh token.</p>
           <p>Please <a href="https://myaccount.google.com/permissions" target="_blank">revoke access</a> for this app, then <a href="/oauth/authorize">try again</a>.</p>`
        ),
        500
      );
    }

    // Fetch Google user profile
    const userRes = await fetch(GOOGLE_USERINFO_URL, {
      headers: { Authorization: `Bearer ${rawTokens.access_token}` },
    });

    if (!userRes.ok) {
      return c.html(
        page("Error", "<p>Failed to fetch your Google profile.</p><p><a href='/oauth/authorize'>Try again</a></p>"),
        500
      );
    }

    const user = (await userRes.json()) as GoogleUserInfo;

    // Optional domain restriction
    if (c.env.ALLOWED_DOMAIN && !user.email.endsWith(`@${c.env.ALLOWED_DOMAIN}`)) {
      return c.html(
        page(
          "Access Denied",
          `<p>Only <strong>@${escapeHtml(c.env.ALLOWED_DOMAIN)}</strong> accounts are allowed.</p>
           <p>You signed in as <strong>${escapeHtml(user.email)}</strong>.</p>`
        ),
        403
      );
    }

    // Persist tokens and user info to storage
    const tokens: GoogleTokens = {
      access_token: rawTokens.access_token,
      refresh_token: rawTokens.refresh_token,
      expires_in: rawTokens.expires_in,
      expiry_date: Date.now() + rawTokens.expires_in * 1000,
      token_type: rawTokens.token_type,
    };

    await Promise.all([
      saveTokens(tokensStorage, user.email, tokens),
      saveUserInfo(tokensStorage, user.email, user),
    ]);

    // Issue a short-lived JWT as a session cookie
    const jwt = await signJWT({ email: user.email, authMethod: "oauth" }, c.env.JWT_SECRET);
    const isSecure = new URL(c.req.url).protocol === "https:";
    c.header("Set-Cookie", makeSessionCookie(jwt, isSecure));

    return c.html(
      page(
        "Signed In",
        `<p>Welcome, <strong>${escapeHtml(user.name)}</strong>!</p>
         <p>You are now authenticated as <strong>${escapeHtml(user.email)}</strong>.</p>
         <p>You can now use the MCP server. Generate an API key for programmatic access:</p>
         <p><a class="btn" href="/auth/status">View Status &amp; API Keys</a></p>`
      )
    );
  });
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function buildCallbackUrl(requestUrl: string): string {
  const u = new URL(requestUrl);
  u.pathname = "/oauth/callback";
  u.search = "";
  return u.toString();
}
