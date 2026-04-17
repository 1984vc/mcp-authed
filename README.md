# mcp-authed

Generic MCP server template with Google OAuth, multi-user support, and API key auth.

Uses the [MCP Streamable HTTP transport](https://spec.modelcontextprotocol.io/specification/2025-03-26/basic/transports/#streamable-http) — runs on **Cloudflare Workers** (no Durable Objects required) or any Web Standards runtime (Node.js 18+, Deno, Bun).

## Features

- **Google OAuth 2.0** — browser-based login, `offline` access, auto token refresh
- **Stateless JWT sessions** — 1-hour HttpOnly cookies, HS256 signed
- **API key auth** — generate a long-lived key via `POST /auth/api-key`, use via `X-API-Token`
- **Multi-user** — each user's tokens stored separately in KV
- **Streamable HTTP transport** — no Durable Objects, no sticky sessions
- **Storage abstraction** — swap KV for Redis or in-memory without changing tools

## Quick Start

### 1. Install

```bash
cd mcp-authed
npm install
```

### 2. Create KV namespaces

```bash
npx wrangler kv namespace create TOKENS_KV
npx wrangler kv namespace create STATE_KV
```

Copy the IDs into `wrangler.jsonc`.

### 3. Configure Google OAuth

1. Go to [Google Cloud Console → Credentials](https://console.cloud.google.com/apis/credentials)
2. Create an **OAuth 2.0 Client ID** (Web application)
3. Add authorized redirect URI: `https://your-worker.workers.dev/oauth/callback`

### 4. Set secrets

```bash
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
npx wrangler secret put JWT_SECRET          # openssl rand -hex 32
```

### 5. Deploy

```bash
npm run deploy
```

## Configuration

| Variable | Where | Description |
|----------|-------|-------------|
| `GOOGLE_CLIENT_ID` | secret | Google OAuth client ID |
| `GOOGLE_CLIENT_SECRET` | secret | Google OAuth client secret |
| `JWT_SECRET` | secret | HS256 signing key (`openssl rand -hex 32`) |
| `ALLOWED_DOMAIN` | var | Optional — restrict login to `@domain.com` |

## Authentication

### OAuth (browser)

1. Navigate to `/oauth/authorize`
2. Sign in with Google
3. You're redirected back with a `mcp_session` JWT cookie set

### API Key (programmatic)

1. Authenticate via OAuth first (or use an existing session)
2. Generate a key:
   ```bash
   curl -X POST https://your-worker.workers.dev/auth/api-key \
     -H 'Cookie: mcp_session=<your-jwt>'
   # → { "api_key": "mcp_abc123..." }
   ```
3. Use the key in future requests:
   ```bash
   curl -H 'X-API-Token: mcp_abc123...' \
     https://your-worker.workers.dev/mcp
   ```

## Endpoints

| Endpoint | Method | Auth | Description |
|----------|--------|------|-------------|
| `/` | GET | — | Server info |
| `/oauth/authorize` | GET | — | Start Google OAuth flow |
| `/oauth/callback` | GET | — | OAuth callback (sets JWT cookie) |
| `/auth/status` | GET | optional | Check auth status |
| `/auth/api-key` | POST | required | Generate API key |
| `/auth/session` | DELETE | required | Clear session cookie |
| `/mcp` | GET/POST | required | MCP Streamable HTTP endpoint |

## MCP Tools

### `whoami`

Returns the authenticated user's identity.

```json
{
  "email": "user@example.com",
  "name": "User Name",
  "picture": "https://...",
  "auth_method": "oauth"
}
```

## Adding New Tools

Edit `src/mcp-server.ts` inside `createMcpServer()`:

```typescript
import { z } from "zod";

server.tool(
  "my_tool",
  "What this tool does",
  {
    param: z.string().describe("A parameter"),
  },
  async ({ param }, extra) => {
    const auth = extra.authInfo?.extra as AuthExtra | undefined;
    const email = auth?.email;

    if (!email) return errorResult("Not authenticated.");

    // Your logic here
    return successResult({ result: `Hello ${email}, you passed: ${param}` });
  }
);
```

## Architecture

```
src/
├── index.ts          # Hono server, route registration, Workers export
├── mcp-server.ts     # McpServer + transport factory, tool definitions
├── oauth.ts          # GET /oauth/authorize + /oauth/callback
├── auth.ts           # JWT sign/verify, cookie helpers, auth resolution
├── storage.ts        # Storage interface + CloudflareKVStorage + MemoryStorage
├── google-client.ts  # Google API client with auto token refresh
├── types.ts          # Shared TypeScript types
└── env.ts            # Cloudflare Workers env bindings
```

## Storage Schema (KV)

| Key | Value | Namespace |
|-----|-------|-----------|
| `google:tokens:{email}` | `GoogleTokens` JSON | `TOKENS_KV` |
| `user-info:{email}` | `GoogleUserInfo` JSON | `TOKENS_KV` |
| `api-key-lookup:{key}` | `ApiKeyData` JSON | `TOKENS_KV` |
| `oauth:state:{uuid}` | `"pending"` (10min TTL) | `STATE_KV` |

## How Sessions Work

```
Browser                    Worker                     Google
   │                          │                          │
   │  GET /oauth/authorize     │                          │
   │──────────────────────────▶│                          │
   │                          │── redirect ──────────────▶│
   │◀─────────────────────────────────────────────────────│
   │  GET /oauth/callback?code │                          │
   │──────────────────────────▶│                          │
   │                          │── POST token exchange ───▶│
   │                          │◀── tokens ───────────────│
   │                          │  store tokens in KV       │
   │                          │  sign JWT (1hr HS256)     │
   │◀──────── Set-Cookie: mcp_session=<jwt> ─────────────│
   │                          │                          │
   │  POST /mcp               │                          │
   │  Cookie: mcp_session=... │                          │
   │──────────────────────────▶│                          │
   │                          │  verify JWT → get email   │
   │                          │  attach authInfo          │
   │                          │  transport.handleRequest()│
   │◀────────── MCP response ─│                          │
```

## Development

```bash
npm run dev        # local dev server (wrangler dev)
npm run typecheck  # TypeScript type checking
npm run deploy     # deploy to Cloudflare Workers
```
