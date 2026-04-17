import { Hono } from "hono";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { Env } from "./env.js";
import { CloudflareKVStorage } from "./storage.js";
import { createApiKey, getTokens, getUserInfoFromStorage, getUserApiKey } from "./storage.js";
import { resolveAuth, signJWT, makeSessionCookie, clearSessionCookie } from "./auth.js";
import { registerOAuthRoutes } from "./oauth.js";
import { createMcpServer } from "./mcp-server.js";

// ─── HTML helpers ─────────────────────────────────────────────────────────────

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
  *{box-sizing:border-box}
  body{font-family:system-ui,sans-serif;max-width:520px;margin:60px auto;padding:0 24px;color:#1a1a1a;line-height:1.5}
  h1{font-size:1.4em;margin-bottom:0.25em}
  h2{font-size:1em;font-weight:600;margin:1.8em 0 0.5em;color:#444}
  p{margin:0.4em 0}
  a{color:#2563eb}
  .card{background:#f8f8f8;border:1px solid #e5e5e5;border-radius:8px;padding:16px 20px;margin:1em 0}
  .avatar{width:40px;height:40px;border-radius:50%;vertical-align:middle;margin-right:10px}
  .badge{display:inline-block;font-size:0.75em;padding:2px 8px;border-radius:999px;background:#e0f2fe;color:#0369a1;font-weight:500}
  .key{font-family:monospace;font-size:0.85em;background:#f1f5f9;padding:10px 14px;border-radius:6px;word-break:break-all;position:relative;display:block;margin:0.5em 0}
  .btn{display:inline-block;padding:8px 16px;border-radius:6px;font-size:0.9em;font-weight:500;cursor:pointer;text-decoration:none;border:none}
  .btn-primary{background:#2563eb;color:#fff}
  .btn-danger{background:#fff;color:#dc2626;border:1px solid #dc2626}
  .btn-sm{padding:4px 12px;font-size:0.82em}
  form{display:inline}
  .meta{color:#888;font-size:0.82em}
  .actions{margin-top:1.2em;display:flex;gap:8px;flex-wrap:wrap}
</style>
</head><body>${body}</body></html>`;
}

// ─── App ──────────────────────────────────────────────────────────────────────

const app = new Hono<{ Bindings: Env }>();

// ─── /oauth/* ─────────────────────────────────────────────────────────────────
//
// OAuth routes are registered lazily inside the fetch handler so they have
// access to per-request env bindings (Cloudflare Workers pattern).
// We register them once and cache the result.

let oauthRoutesRegistered = false;

function ensureOAuthRoutes(env: Env): void {
  if (oauthRoutesRegistered) return;
  oauthRoutesRegistered = true;
  const tokensStorage = new CloudflareKVStorage(env.TOKENS_KV);
  const stateStorage = new CloudflareKVStorage(env.STATE_KV);
  registerOAuthRoutes(app, tokensStorage, stateStorage);
}

// ─── /auth/status ─────────────────────────────────────────────────────────────
//
// Returns HTML for browsers, JSON for API clients (Accept: application/json).

app.get("/auth/status", async (c) => {
  const storage = new CloudflareKVStorage(c.env.TOKENS_KV);
  const auth = await resolveAuth(c.req.raw, storage, c.env.JWT_SECRET);
  const wantsJson = c.req.header("accept")?.includes("application/json");

  if (!auth) {
    if (wantsJson) return c.json({ authenticated: false }, 200);
    return c.html(page("Not Signed In", `
      <h1>mcp-authed</h1>
      <p>You are not signed in.</p>
      <div class="actions">
        <a class="btn btn-primary" href="/oauth/authorize">Sign in with Google</a>
      </div>
    `));
  }

  const [userInfo, existingKey] = await Promise.all([
    getUserInfoFromStorage(storage, auth.email),
    getUserApiKey(storage, auth.email),
  ]);

  if (wantsJson) {
    return c.json({
      authenticated: true,
      email: auth.email,
      name: userInfo?.name ?? null,
      picture: userInfo?.picture ?? null,
      auth_method: auth.authMethod,
      has_api_key: existingKey !== null,
    });
  }

  const mcpUrl = new URL("/mcp", c.req.url).href;
  const avatarHtml = userInfo?.picture
    ? `<img class="avatar" src="${escapeHtml(userInfo.picture)}" alt="">`
    : "";

  // ── API key section ───────────────────────────────────────────────────────
  const apiKeySection = existingKey
    ? /* Has a key — show it hidden with reveal + copy-without-reveal buttons */
      `<div class="key-wrap">
        <code class="key" id="apikey" style="filter:blur(4px);user-select:none;transition:filter 0.2s">${escapeHtml(existingKey)}</code>
        <div class="actions" style="margin-top:0.5em">
          <button class="btn btn-primary btn-sm" id="revealBtn"
            onclick="var el=document.getElementById('apikey');var shown=el.style.filter==='none';el.style.filter=shown?'blur(4px)':'none';el.style.userSelect=shown?'none':'text';this.textContent=shown?'Reveal':'Hide'">
            Reveal
          </button>
          <button class="btn btn-primary btn-sm"
            onclick="navigator.clipboard.writeText('${escapeHtml(existingKey)}');this.textContent='Copied!';setTimeout(()=>this.textContent='Copy',1500)">
            Copy
          </button>
          <form method="POST" action="/auth/api-key">
            <input type="hidden" name="regenerate" value="1">
            <button class="btn btn-danger btn-sm" type="submit"
              onclick="return confirm('This will permanently invalidate your current key. Continue?')">
              Regenerate
            </button>
          </form>
        </div>
      </div>`
    : /* No key yet */
      `<p class="meta">No API key yet. Generate one to use the MCP server without a browser session.</p>
       <form method="POST" action="/auth/api-key">
         <button class="btn btn-primary btn-sm" type="submit">Generate API Key</button>
       </form>`;

  return c.html(page("Status", `
    <h1>mcp-authed</h1>

    <div class="card">
      <p>
        ${avatarHtml}
        <strong>${escapeHtml(userInfo?.name ?? auth.email)}</strong>
        <span class="badge">${escapeHtml(auth.authMethod)}</span>
      </p>
      <p class="meta">${escapeHtml(auth.email)}</p>
    </div>

    <h2>MCP Server URL</h2>
    <code class="key">${escapeHtml(mcpUrl)}</code>

    <h2>API Key</h2>
    ${apiKeySection}

    <div class="actions" style="margin-top:2.5em;padding-top:1.2em;border-top:1px solid #e5e5e5">
      <a class="btn btn-danger btn-sm" href="/oauth/authorize">Re-authorize Google</a>
    </div>
  `));
});

// ─── POST /auth/api-key ───────────────────────────────────────────────────────
//
// Creates a new API key. Without ?regenerate, returns the existing key if one
// exists. With regenerate=1 in body, always issues a fresh key (old one revoked).

app.post("/auth/api-key", async (c) => {
  const storage = new CloudflareKVStorage(c.env.TOKENS_KV);
  const auth = await resolveAuth(c.req.raw, storage, c.env.JWT_SECRET);

  if (!auth) {
    return c.json({ error: "Unauthorized. Please authenticate via /oauth/authorize." }, 401);
  }

  const tokens = await getTokens(storage, auth.email);
  if (!tokens) {
    return c.json(
      { error: "No Google credentials found. Please authorize at /oauth/authorize first." },
      400
    );
  }

  const wantsJson = c.req.header("accept")?.includes("application/json");

  // Check if explicit regenerate was requested
  const body = await c.req.parseBody().catch(() => ({}) as Record<string, string>);
  const isRegenerate = (body as Record<string, string>)["regenerate"] === "1";

  // For JSON API callers without regenerate flag: return existing key if present
  const existingKey = await getUserApiKey(storage, auth.email);
  if (!isRegenerate && existingKey) {
    if (wantsJson) return c.json({ api_key: existingKey });
    // Browser without regenerate flag shouldn't land here (status page links directly)
    // but redirect to status to be safe
    return c.redirect("/auth/status", 303);
  }

  // Generate (or regenerate) key
  const apiKey = await createApiKey(storage, auth.email);

  const isSecure = new URL(c.req.url).protocol === "https:";
  const jwt = await signJWT({ email: auth.email, authMethod: auth.authMethod }, c.env.JWT_SECRET);
  c.header("Set-Cookie", makeSessionCookie(jwt, isSecure));

  if (wantsJson) return c.json({ api_key: apiKey });

  // ── HTML result page ──────────────────────────────────────────────────────
  const userInfo = await getUserInfoFromStorage(storage, auth.email);
  const mcpUrl = new URL("/mcp", c.req.url).href;
  const verb = isRegenerate ? "API Key Regenerated" : "API Key Generated";

  return c.html(page(verb, `
    <h1>${verb}</h1>
    <p>Signed in as <strong>${escapeHtml(userInfo?.name ?? auth.email)}</strong></p>

    <h2>Your API Key</h2>
    <p class="meta">Use it as the <code>X-API-Token</code> header.</p>
    <code class="key" id="apikey">${escapeHtml(apiKey)}</code>
    <div class="actions" style="margin-top:0.5em">
      <button class="btn btn-primary btn-sm"
        onclick="navigator.clipboard.writeText(document.getElementById('apikey').textContent.trim());this.textContent='Copied!';setTimeout(()=>this.textContent='Copy',1500)">
        Copy
      </button>
    </div>

    <h2>MCP Server URL</h2>
    <code class="key">${escapeHtml(mcpUrl)}</code>

    <h2>Usage</h2>
    <pre class="key">curl -H 'X-API-Token: ${escapeHtml(apiKey)}' \\
  ${escapeHtml(mcpUrl)}</pre>

    <div class="actions" style="margin-top:1.5em;padding-top:1em;border-top:1px solid #e5e5e5">
      <a class="btn btn-primary" href="/auth/status">Back to Status</a>
      <form method="POST" action="/auth/api-key">
        <input type="hidden" name="regenerate" value="1">
        <button class="btn btn-danger btn-sm" type="submit"
          onclick="return confirm('This will permanently invalidate your current key. Continue?')">
          Regenerate Key
        </button>
      </form>
    </div>
  `));
});

// ─── DELETE /auth/session ─────────────────────────────────────────────────────

app.delete("/auth/session", (c) => {
  const isSecure = new URL(c.req.url).protocol === "https:";
  c.header("Set-Cookie", clearSessionCookie(isSecure));
  return c.json({ ok: true });
});

// ─── /mcp ─────────────────────────────────────────────────────────────────────
//
// All MCP traffic goes here. We create a fresh McpServer + transport per
// request — this is the stateless pattern recommended by the SDK for Workers.
// authInfo is resolved from the request and forwarded to the transport.

app.all("/mcp", async (c) => {
  if (c.req.method === "GET") {
    return c.json(
      {
        jsonrpc: "2.0",
        error: { code: -32000, message: "Method not allowed (stateless mode)" },
        id: null,
      },
      405,
      { Allow: "POST, DELETE" },
    );
  }

  const storage = new CloudflareKVStorage(c.env.TOKENS_KV);
  const auth = await resolveAuth(c.req.raw, storage, c.env.JWT_SECRET);

  if (!auth) {
    return c.json(
      {
        jsonrpc: "2.0",
        error: { code: -32001, message: "Unauthorized. Provide a valid session cookie or X-API-Token header." },
        id: null,
      },
      401
    );
  }

  const mcpServer = createMcpServer(storage, c.env.GOOGLE_CLIENT_ID, c.env.GOOGLE_CLIENT_SECRET);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined, // stateless
  });

  await mcpServer.connect(transport);

  return transport.handleRequest(c.req.raw, {
    authInfo: {
      token: "session",
      clientId: auth.email,
      scopes: [],
      extra: { email: auth.email, authMethod: auth.authMethod },
    },
  });
});

// ─── / ────────────────────────────────────────────────────────────────────────

app.get("/", (c) => {
  return c.json({
    name: "mcp-authed",
    version: "0.2.0",
    description: "Generic MCP server with Google OAuth authentication",
    endpoints: {
      oauth: {
        authorize: "GET /oauth/authorize",
        callback:  "GET /oauth/callback",
      },
      auth: {
        status:    "GET  /auth/status",
        apiKey:    "POST /auth/api-key",
        logout:    "DELETE /auth/session",
      },
      mcp: "POST/GET /mcp",
    },
  });
});

// ─── Cloudflare Workers export ────────────────────────────────────────────────

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    // Register OAuth routes once (needs env for storage bindings)
    ensureOAuthRoutes(env);
    return app.fetch(request, env, ctx);
  },
};
