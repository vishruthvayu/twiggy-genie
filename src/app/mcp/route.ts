import { NextRequest, NextResponse } from "next/server";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { getDb } from "@/lib/db/client";
import { authenticateBearer } from "@/lib/auth";
import { buildMcpServer } from "@/lib/mcp/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, GET, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Authorization, Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, Last-Event-ID",
  "Access-Control-Expose-Headers": "Mcp-Session-Id, MCP-Protocol-Version, WWW-Authenticate",
  "Access-Control-Max-Age": "86400",
};

function withCors(res: Response): Response {
  for (const [k, v] of Object.entries(CORS_HEADERS)) res.headers.set(k, v);
  return res;
}

function jsonRpcError(status: number, code: number, message: string): Response {
  return withCors(
    new NextResponse(JSON.stringify({ jsonrpc: "2.0", error: { code, message }, id: null }), {
      status,
      headers: { "Content-Type": "application/json" },
    }),
  );
}

export async function OPTIONS() {
  return withCors(new NextResponse(null, { status: 204 }));
}

export async function GET() {
  return jsonRpcError(405, -32000, "Method not allowed. This stateless MCP server accepts POST requests only.");
}

export async function DELETE() {
  return jsonRpcError(405, -32000, "Method not allowed. This stateless MCP server accepts POST requests only.");
}

export async function POST(req: NextRequest) {
  const auth = req.headers.get("authorization") ?? "";
  const match = auth.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return withCors(
      new NextResponse(JSON.stringify({ code: "unauthorized", message: "Missing Bearer token" }), {
        status: 401,
        headers: { "Content-Type": "application/json", "WWW-Authenticate": 'Bearer realm="twiggy-mcp"' },
      }),
    );
  }
  const db = getDb();
  const user = await authenticateBearer(db, match[1].trim());
  if (!user) {
    return withCors(
      new NextResponse(JSON.stringify({ code: "unauthorized", message: "Invalid or expired token" }), {
        status: 401,
        headers: { "Content-Type": "application/json", "WWW-Authenticate": 'Bearer realm="twiggy-mcp", error="invalid_token"' },
      }),
    );
  }

  try {
    const bodyText = await req.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(bodyText);
    } catch {
      return jsonRpcError(400, -32700, "Parse error: Invalid JSON");
    }

    // Stateless transport: a fresh server + transport per request.
    const server = buildMcpServer(db, user);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);

    const request = new Request(req.url, {
      method: "POST",
      headers: req.headers,
      body: JSON.stringify(parsed),
    });
    const response = await transport.handleRequest(request, { parsedBody: parsed });
    await transport.close();
    await server.close();
    return withCors(response);
  } catch (e) {
    console.error("MCP POST error", e);
    return jsonRpcError(500, -32603, "Internal server error");
  }
}
