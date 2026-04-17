# mcp-authed

Generic MCP server template with Google OAuth authentication, multi-user support, and API key auth.

## Features

- **Google OAuth 2.0** - Browser-based authentication flow
- **Multi-user support** - Each user's tokens stored separately in KV
- **API Key auth** - Generate API keys for programmatic/non-browser access
- **Auto token refresh** - Handles token expiration automatically

## Setup

1. Create a Google OAuth project:
   - Go to [Google Cloud Console](https://console.cloud.google.com/)
   - Create credentials for OAuth 2.0 Client ID
   - Set authorized redirect URI to `{your-domain}/oauth/callback`

2. Configure environment:
   ```bash
   cp .env.example .env
   # Edit .env with your values
   ```

3. Required environment variables:
   - `GOOGLE_CLIENT_ID` - Your Google OAuth client ID
   - `GOOGLE_CLIENT_SECRET` - Your Google OAuth client secret
   - `COOKIE_SECRET` - Random secret for cookie signing (generate with `openssl rand -hex 32`)

4. Optional:
   - `ALLOWED_DOMAIN` - Restrict login to a specific domain (e.g., `example.com`)

5. Deploy:
   ```bash
   npm install
   npm run deploy
   ```

## Authentication

### OAuth (Browser)

1. Navigate to `/oauth/authorize`
2. Complete Google sign-in
3. You'll be redirected back with `authenticated=true` in the URL

### API Key (Programmatic)

1. First authenticate via OAuth to get your initial API token
2. Use the token to generate an API key:
   ```bash
   curl -X POST https://your-domain/auth/api-key \
     -H "X-API-Token: your-oauth-token"
   ```
3. Use the returned API key in subsequent requests:
   ```bash
   curl -H "X-API-Token: mcp_your-api-key" https://your-domain/mcp/...
   ```

## Endpoints

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/oauth/authorize` | GET | Start OAuth flow |
| `/oauth/callback` | GET | OAuth callback |
| `/auth/status` | GET | Check auth status |
| `/auth/api-key` | POST | Generate API key |
| `/mcp/*` | * | MCP protocol endpoints |

## Adding Tools

To add new tools, modify `src/mcp-server.ts`:

```typescript
this.defineTool('tool_name', {
  description: 'Tool description',
  input: z.object({ /* input schema */ }),
  output: {},
  handler: async ({ input }) => {
    const email = this.props?.email;
    // Tool logic here
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
    };
  },
});
```

## Architecture

```
src/
├── index.ts           # Worker entry, routes all endpoints
├── mcp-server.ts      # MCP agent with tool definitions
├── google-handler.ts  # OAuth flow handlers
├── google-client.ts   # Google API client with auto-refresh
├── auth-service.ts    # Token/API key storage
├── types.ts           # TypeScript interfaces
└── env.ts             # Environment bindings
```

## KV Storage Schema

| Key Pattern | Value |
|-------------|-------|
| `google:tokens:{email}` | Google OAuth tokens |
| `user-info:{email}` | User profile info |
| `api-key-lookup:{key}` | API key → email mapping |
| `oauth-state:{uuid}` | OAuth state (10min TTL) |
