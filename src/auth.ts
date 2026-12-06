import OAuthProvider, {
	type AuthRequest,
	type OAuthHelpers,
	type OAuthResourceAuth,
} from "@cloudflare/workers-oauth-provider";
import type { Actor, Hub } from "./hub";

export interface HubEnv {
	HUB: DurableObjectNamespace<Hub>;
	OAUTH_KV: KVNamespace;
	OAUTH_PROVIDER: OAuthHelpers;
	GITHUB_CLIENT_ID?: string;
	GITHUB_CLIENT_SECRET?: string;
	GITHUB_OWNER_ID: string;
	GROK_TOKEN?: string;
}

const origin = "https://cj-ai-media-hub.c-robertson4.workers.dev";
const callback = origin + "/github/callback";
const scope = "hub:access";
const cookie = "__Host-cj-login";
const chatgptRedirect = "https://chatgpt.com/connector_platform_oauth_redirect";
const privateHeaders = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };

function reply(message: string, status: number) {
	return new Response(message, { status, headers: privateHeaders });
}

function redirect(location: string, cookieValue: string) {
	return new Response(null, {
		status: 303,
		headers: { ...privateHeaders, Location: location, "Set-Cookie": cookieValue },
	});
}

export function hub(env: HubEnv) {
	return env.HUB.getByName("private-cj-media-hub");
}

const random = () =>
	Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
		byte.toString(16).padStart(2, "0"),
	).join("");
const digest = (value: string) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));

async function authorize(request: Request, env: HubEnv) {
	if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET || !env.GITHUB_OWNER_ID) {
		return reply("Sign-in is unavailable.", 503);
	}
	const url = new URL(request.url);
	const helpers = env.OAUTH_PROVIDER;
	if (url.pathname === "/authorize") {
		if (request.method !== "GET" && request.method !== "POST")
			return reply("Method not allowed.", 405);
		if (request.method === "POST" && request.headers.get("Origin") !== origin)
			return reply("Forbidden.", 403);
		const auth = await helpers.parseAuthRequest(request);
		if (
			auth.redirectUri !== chatgptRedirect ||
			auth.codeChallengeMethod !== "S256" ||
			!auth.codeChallenge ||
			!auth.state ||
			auth.scope.some((value) => value !== scope)
		) {
			return reply("Unsupported OAuth request.", 400);
		}

		if (request.method === "GET") {
			return new Response(
				'<!doctype html><html lang="en"><meta charset="utf-8"><title>CJ AI Media Hub</title><h1>Connect CJ AI Media Hub to ChatGPT</h1><p>This grants ChatGPT read and write access to your shared project messages, knowledge and handovers. Continue with the authorised GitHub account.</p><form method="post"><button>Sign in with GitHub and allow access</button></form></html>',
				{
					headers: {
						...privateHeaders,
						"Content-Type": "text/html; charset=utf-8",
						"Content-Security-Policy":
							"default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
					},
				},
			);
		}

		const state = random();
		const verifier = random();
		await hub(env).startLogin(state, JSON.stringify({ auth, verifier }));
		const challenge = btoa(String.fromCharCode(...new Uint8Array(await digest(verifier))))
			.replace(/=/g, "")
			.replace(/\+/g, "-")
			.replace(/\//g, "_");
		const github = new URL("https://github.com/login/oauth/authorize");
		github.search = new URLSearchParams({
			client_id: env.GITHUB_CLIENT_ID,
			redirect_uri: callback,
			state,
			code_challenge: challenge,
			code_challenge_method: "S256",
		}).toString();
		return redirect(
			github.href,
			`${cookie}=${state}; Max-Age=300; Path=/; HttpOnly; Secure; SameSite=Lax`,
		);
	}

	if (request.method !== "GET") return reply("Method not allowed.", 405);
	const code = url.searchParams.get("code");
	const state = url.searchParams.get("state");
	const browserState = request.headers
		.get("Cookie")
		?.split(";")
		.map((part) => part.trim())
		.find((part) => part.startsWith(cookie + "="))
		?.slice(cookie.length + 1);
	if (!code || !state || state !== browserState) return reply("Invalid sign-in request.", 400);
	const pending = await hub(env).consumeLogin(state);
	if (!pending) return reply("Sign-in expired. Start again from ChatGPT.", 400);
	const { auth, verifier } = JSON.parse(pending) as { auth: AuthRequest; verifier: string };

	const exchange = await fetch("https://github.com/login/oauth/access_token", {
		method: "POST",
		headers: { Accept: "application/json" },
		body: new URLSearchParams({
			client_id: env.GITHUB_CLIENT_ID,
			client_secret: env.GITHUB_CLIENT_SECRET,
			redirect_uri: callback,
			code,
			code_verifier: verifier,
		}),
		redirect: "manual",
	});
	const tokens = await exchange.json<{ access_token?: string }>();
	if (!exchange.ok || !tokens.access_token) return reply("GitHub sign-in failed.", 403);
	const profile = await fetch("https://api.github.com/user", {
		headers: {
			Authorization: `Bearer ${tokens.access_token}`,
			"User-Agent": "CJ-AI-Media-Hub",
		},
		redirect: "manual",
	});
	const identity = await profile.json<{ id?: number }>();
	if (!profile.ok || String(identity.id) !== env.GITHUB_OWNER_ID)
		return reply("Account is not authorised.", 403);
	const grant = await helpers.completeAuthorization({
		request: auth,
		userId: env.GITHUB_OWNER_ID,
		metadata: {},
		scope: [scope],
		props: { ownerId: env.GITHUB_OWNER_ID },
	});
	return redirect(
		grant.redirectTo,
		`${cookie}=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax`,
	);
}

export function authenticatedHandler(
	serve: (
		request: Request,
		env: HubEnv,
		ctx: ExecutionContext,
		actor: Actor,
	) => Promise<Response> | Response,
) {
	const oauth = new OAuthProvider<HubEnv>({
		apiRoute: "/mcp",
		apiHandler: {
			fetch(request, env, ctx) {
				const props = ctx.props as { ownerId?: string } | undefined;
				if (!env.GITHUB_OWNER_ID || props?.ownerId !== env.GITHUB_OWNER_ID)
					return reply("Forbidden.", 403);
				if (
					!(ctx as ExecutionContext & { auth?: OAuthResourceAuth }).auth?.scope.includes(
						scope,
					)
				)
					return reply("Insufficient scope.", 403);
				return serve(request, env, ctx, "chatgpt");
			},
		},
		defaultHandler: {
			async fetch(request, env) {
				if (!["/authorize", "/github/callback"].includes(new URL(request.url).pathname))
					return reply("Not found.", 404);
				try {
					return await authorize(request, env);
				} catch {
					return reply("Unable to complete sign-in.", 400);
				}
			},
		},
		authorizeEndpoint: "/authorize",
		tokenEndpoint: "/token",
		clientRegistrationEndpoint: "/register",
		clientRegistrationTTL: undefined,
		clientRegistrationCallback({ clientMetadata }) {
			const uris = clientMetadata.redirect_uris;
			if (!Array.isArray(uris) || uris.length !== 1 || uris[0] !== chatgptRedirect) {
				return {
					code: "invalid_redirect_uri",
					description: "Use the ChatGPT OAuth callback.",
				};
			}
		},
		scopesSupported: [scope],
		requiredScopes: [scope],
		resourceMetadata: {
			resource: origin + "/mcp",
			authorization_servers: [origin],
			resource_name: "CJ AI Media Hub",
		},
	});

	return {
		async fetch(request: Request, env: HubEnv, ctx: ExecutionContext) {
			const url = new URL(request.url);
			if (!env.OAUTH_KV) return reply("Hub configuration is incomplete.", 503);
			if (url.hostname !== new URL(origin).hostname) return reply("Not found.", 404);
			if (url.pathname === "/mcp") {
				const requestOrigin = request.headers.get("Origin");
				if (
					requestOrigin &&
					![origin, "https://chatgpt.com", "https://grok.com"].includes(requestOrigin)
				) {
					return reply("Forbidden.", 403);
				}
				const match = request.headers
					.get("Authorization")
					?.match(/^Bearer ([a-f0-9]{64})$/i);
				if (
					match &&
					env.GROK_TOKEN &&
					/^[a-f0-9]{64}$/.test(env.GROK_TOKEN) &&
					crypto.subtle.timingSafeEqual(
						await digest(match[1]),
						await digest(env.GROK_TOKEN),
					)
				) {
					return serve(request, env, ctx, "grok");
				}
			}
			return oauth.fetch(request, env, ctx);
		},
	};
}
