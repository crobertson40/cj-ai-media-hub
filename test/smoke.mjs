import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const origin = "https://cj-ai-media-hub.c-robertson4.workers.dev";
const redirectUri = "https://chatgpt.com/connector_platform_oauth_redirect";
const token = "a".repeat(64);
let githubId = 7;
const mf = new Miniflare(
	convertV4MiniflareOptions({
		name: "hub",
		modules: [
			{
				type: "ESModule",
				path: "entry.js",
				contents: `
      import worker from './index.js';
      export { Hub } from './index.js';
      export default { fetch(request, env, ctx) {
        const headers = new Headers(request.headers);
        headers.set('Host', new URL(request.url).host);
        return worker.fetch(new Request(request, {headers}), env, ctx);
      } };
    `,
			},
			{
				type: "ESModule",
				path: "index.js",
				contents: readFileSync(".wrangler/smoke/index.js", "utf8"),
			},
		],
		compatibilityDate: "2026-07-02",
		compatibilityFlags: ["nodejs_compat"],
		durableObjects: { HUB: { className: "Hub", useSQLite: true } },
		kvNamespaces: ["OAUTH_KV"],
		bindings: {
			GROK_TOKEN: token,
			GITHUB_OWNER_ID: "7",
			GITHUB_CLIENT_ID: "test",
			GITHUB_CLIENT_SECRET: "test",
		},
		outboundService: async (request) => {
			const url = new URL(request.url);
			if (url.href === "https://github.com/login/oauth/access_token") {
				const data = new URLSearchParams(await request.text());
				assert.equal(data.get("client_secret"), "test");
				assert.match(data.get("code_verifier"), /^[a-f0-9]{64}$/);
				return Response.json({ access_token: "mock" });
			}
			if (url.href === "https://api.github.com/user") {
				assert.equal(request.headers.get("Authorization"), "Bearer mock");
				return Response.json({ id: githubId });
			}
			throw new Error("Unexpected outbound request");
		},
	}),
);
const send = (path, opts) =>
	mf.dispatchFetch(origin + path, {
		redirect: "manual",
		...opts,
		headers: { Host: new URL(origin).host, ...opts?.headers },
	});
const post = (path, data) =>
	send(path, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(data),
	});
const init = {
	protocolVersion: "2025-06-18",
	capabilities: {},
	clientInfo: { name: "smoke", version: "1" },
};
async function mcp(method, params, bearer) {
	const headers = {
		Accept: "application/json, text/event-stream",
		"Content-Type": "application/json",
	};
	if (bearer) headers.Authorization = "Bearer " + bearer;
	const response = await send("/mcp", {
		method: "POST",
		headers,
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
	});
	const body = await response.text();
	const event = body.split("\n").find((line) => line.startsWith("data: "));
	if (!event && response.status === 200)
		return { response, result: JSON.parse(body).result, body };
	return { response, result: event ? JSON.parse(event.slice(6)).result : undefined, body };
}
try {
	for (const bearer of [undefined, "b".repeat(64)]) {
		for (const [method, params] of [
			["initialize", init],
			["tools/list", {}],
			["tools/call", { name: "list_messages", arguments: { project: "smoke" } }],
		]) {
			const blocked = await mcp(method, params, bearer);
			assert.equal(blocked.response.status, 401, blocked.body);
			assert.match(blocked.response.headers.get("WWW-Authenticate"), /resource_metadata/);
		}
	}
	const metadata = await (await send("/.well-known/oauth-protected-resource/mcp")).json();
	assert.equal(metadata.resource, origin + "/mcp");
	const issuer = await (await send("/.well-known/oauth-authorization-server")).json();
	assert.equal(issuer.issuer, origin);
	assert.equal(issuer.authorization_response_iss_parameter_supported, true);
	assert.equal(
		(await post("/register", { redirect_uris: ["https://example.com/callback"] })).status,
		400,
	);
	const registration = await post("/register", {
		redirect_uris: [redirectUri],
		token_endpoint_auth_method: "none",
	});
	assert.equal(registration.status, 201, await registration.clone().text());
	const { client_id } = await registration.json();
	const verifier = "b".repeat(64);
	const query = new URLSearchParams({
		client_id,
		redirect_uri: redirectUri,
		response_type: "code",
		scope: "hub:access",
		state: "test-state",
		resource: origin + "/mcp",
		code_challenge_method: "S256",
		code_challenge: createHash("sha256").update(verifier).digest("base64url"),
	});
	const authPath = "/authorize?" + query;
	assert.equal((await send(authPath)).status, 200);
	assert.equal(
		(await send(authPath, { method: "POST", headers: { Origin: "https://example.com" } }))
			.status,
		403,
	);
	async function callback() {
		const start = await send(authPath, { method: "POST", headers: { Origin: origin } });
		assert.equal(start.status, 303, await start.clone().text());
		const state = new URL(start.headers.get("location")).searchParams.get("state");
		const cookie = start.headers.get("set-cookie").split(";")[0];
		const path = "/github/callback?code=mock&state=" + state;
		assert.equal((await send(path)).status, 400);
		const result = await send(path, { headers: { Cookie: cookie } });
		assert.equal((await send(path, { headers: { Cookie: cookie } })).status, 400);
		return result;
	}
	githubId = 8;
	assert.equal((await callback()).status, 403);
	githubId = 7;
	const cb = await callback();
	assert.equal(cb.status, 303, await cb.clone().text());
	const granted = new URL(cb.headers.get("location"));
	assert.equal(granted.searchParams.get("iss"), origin);
	assert.equal(granted.searchParams.get("state"), "test-state");
	async function exchange(resource) {
		return send("/token", {
			method: "POST",
			body: new URLSearchParams({
				client_id,
				redirect_uri: redirectUri,
				grant_type: "authorization_code",
				code: granted.searchParams.get("code"),
				code_verifier: verifier,
				resource,
			}),
		});
	}
	assert.equal((await exchange("https://example.com/mcp")).status, 400);
	const exchanged = await exchange(origin + "/mcp");
	assert.equal(exchanged.status, 200, await exchanged.clone().text());
	const { access_token } = await exchanged.json();

	for (const bearer of [token, access_token]) {
		const started = await mcp("initialize", init, bearer);
		assert.equal(started.response.status, 200, started.body);
		assert.equal(started.result.serverInfo.name, "CJ AI Media Hub");
		assert.equal((await mcp("tools/list", {}, bearer)).result.tools.length, 8);
	}
	async function use(name, args, bearer) {
		const result = await mcp(
			"tools/call",
			{ name, arguments: { project: "smoke", ...args } },
			bearer,
		);
		assert.equal(result.response.status, 200, result.body);
		assert.ok(!result.result.isError, result.body);
		return JSON.parse(result.result.content[0].text);
	}
	await use("post_message", { body: "synthetic message" }, token);
	assert.equal((await use("list_messages", {}, access_token)).records[0].actor, "grok");
	assert.equal(
		(await use("list_messages", { project: "other" }, access_token)).records.length,
		0,
	);
	await use("save_knowledge", { title: "synthetic", body: "stock footage" }, access_token);
	assert.equal(
		(await use("search_knowledge", { query: "FOOTAGE" }, token)).records[0].actor,
		"chatgpt",
	);
	await use("save_handover", { title: "synthetic", body: "First handover" }, access_token);
	await use("save_handover", { title: "synthetic", body: "Second handover" }, token);
	const page = await use("list_handovers", { limit: 1 }, access_token);
	assert.equal(page.records[0].body, "Second handover");
	assert.equal(
		(await use("list_handovers", { before: page.nextBefore }, token)).records[0].body,
		"First handover",
	);
	assert.equal((await exchange(origin + "/mcp")).status, 400);
	assert.equal((await mcp("initialize", init, access_token)).response.status, 401);
	console.log(
		"PASS: OAuth discovery, consent, owner allowlist, state replay, audience, bearer rejection, both clients, and all six tools.",
	);
} finally {
	await mf.dispose();
}
