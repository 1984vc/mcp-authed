import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { Storage } from "./storage.js";
import { getTokens, getUserInfoFromStorage } from "./storage.js";
import { GoogleClient } from "./google-client.js";
import type { AuthExtra } from "./types.js";

// ─── Helpers ──────────────────────────────────────────────────────────────────

function errorResult(message: string) {
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: message }],
  };
}

function successResult(data: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: typeof data === "string" ? data : JSON.stringify(data, null, 2),
      },
    ],
  };
}

// ─── MCP Server factory ───────────────────────────────────────────────────────
//
// Returns a configured McpServer instance. Call this once at startup.
// Tools access user identity via extra.authInfo?.extra (set by auth middleware).

export function createMcpServer(
  storage: Storage,
  googleClientId: string,
  googleClientSecret: string
): McpServer {
  const server = new McpServer({
    name: "mcp-authed",
    version: "1.0.0",
  });

  // ── whoami ─────────────────────────────────────────────────────────────────
  server.tool(
    "whoami",
    "Returns the authenticated user's identity information",
    {},
    async (_args, extra) => {
      const auth = extra.authInfo?.extra as AuthExtra | undefined;
      const email = auth?.email;
      const authMethod = auth?.authMethod ?? "oauth";

      if (!email) {
        return errorResult("Not authenticated.");
      }

      if (authMethod === "api_key") {
        // API key users: return cached user info from storage
        const userInfo = await getUserInfoFromStorage(storage, email);
        if (!userInfo) {
          return errorResult("User info not found. Please re-authenticate via OAuth.");
        }
        return successResult({
          email: userInfo.email,
          name: userInfo.name,
          picture: userInfo.picture,
          auth_method: authMethod,
        });
      }

      // OAuth users: fetch live from Google (auto-refreshes token if expired)
      const tokens = await getTokens(storage, email);
      if (!tokens) {
        return errorResult("No Google credentials found. Please authorize at /oauth/authorize.");
      }

      const client = new GoogleClient(
        tokens,
        googleClientId,
        googleClientSecret,
        storage,
        email
      );

      try {
        const userInfo = await client.getUserInfo();
        return successResult({
          email: userInfo.email,
          name: userInfo.name,
          picture: userInfo.picture,
          auth_method: authMethod,
        });
      } catch (error) {
        return errorResult(
          `Failed to get user info: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }
  );

  // ── Add more tools here ────────────────────────────────────────────────────
  // server.tool("tool_name", "Description", { param: z.string() }, async ({ param }, extra) => { ... });

  return server;
}

// ─── Transport factory ────────────────────────────────────────────────────────
//
// Creates a new stateless transport instance.
// In stateless mode every request is independent — no session storage needed.
// The auth middleware attaches authInfo per-request before calling handleRequest().

export function createTransport(): WebStandardStreamableHTTPServerTransport {
  return new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined, // stateless
  });
}
