// Cloudflare Worker environment bindings
export interface Env {
  // KV namespace for all token + user + API key storage
  TOKENS_KV: KVNamespace;

  // KV namespace for OAuth state (CSRF protection, short TTL)
  STATE_KV: KVNamespace;

  // Google OAuth credentials (set via wrangler secret put)
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;

  // JWT signing secret (set via wrangler secret put)
  // Generate with: openssl rand -hex 32
  JWT_SECRET: string;

  // Optional: restrict OAuth login to a specific Google domain (e.g., "example.com")
  // Leave empty for no restriction.
  ALLOWED_DOMAIN: string;
}
