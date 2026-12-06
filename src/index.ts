import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import { authenticatedHandler, hub } from "./auth";
import { registerHub, type Actor, type Hub } from "./hub";

export { Hub } from "./hub";

function createServer(storage: DurableObjectStub<Hub>, actor: Actor) {
	const server = new McpServer({
		name: "CJ AI Media Hub",
		version: "1.0.0",
	});

	server.registerTool(
		"add",
		{ inputSchema: z.object({ a: z.number(), b: z.number() }) },
		async ({ a, b }) => ({
			content: [{ type: "text", text: String(a + b) }],
		}),
	);

	server.registerTool(
		"calculate",
		{
			inputSchema: z.object({
				operation: z.enum(["add", "subtract", "multiply", "divide"]),
				a: z.number(),
				b: z.number(),
			}),
		},
		async ({ operation, a, b }) => {
			let result: number;
			switch (operation) {
				case "add":
					result = a + b;
					break;
				case "subtract":
					result = a - b;
					break;
				case "multiply":
					result = a * b;
					break;
				case "divide":
					if (b === 0)
						return {
							content: [
								{
									type: "text",
									text: "Error: Cannot divide by zero",
								},
							],
						};
					result = a / b;
					break;
			}
			return { content: [{ type: "text", text: String(result) }] };
		},
	);

	registerHub(server, storage, actor);
	return server;
}

export default authenticatedHandler(async (request, env, ctx, actor) => {
	const handle = createMcpHandler(() => createServer(hub(env), actor), {
		allowedOriginHostnames: [
			"cj-ai-media-hub.c-robertson4.workers.dev",
			"chatgpt.com",
			"grok.com",
		],
	});
	const response = await handle(request, env, ctx);
	const headers = new Headers(response.headers);
	headers.set("Cache-Control", "private, no-store");
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers,
	});
});
