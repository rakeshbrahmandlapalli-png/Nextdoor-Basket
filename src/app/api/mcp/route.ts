import { createMcpHandler } from "@modelcontextprotocol/server";
import { createBasketMcpServer } from "@/lib/mcp-server";

// Public, read-only MCP endpoint for AI assistants. It serves the same catalogue an anonymous visitor
// can already read, so it has no sign-in. Add authentication before adding any tool that writes.
export const dynamic = "force-dynamic";

const handler = createMcpHandler(createBasketMcpServer);
const serve = (request: Request) => handler.fetch(request);

export { serve as GET, serve as POST, serve as DELETE };
