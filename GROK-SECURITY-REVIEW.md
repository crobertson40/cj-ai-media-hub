# GROK Security Review — CJ AI Media Hub Authentication Proposal

**Branch:** `security/authentication-review`  
**Date:** 2026-12-06  
**Reviewer:** Grok (independent review of ChatGPT proposal + existing code)  
**Scope:** Research, scripts, and editorial feedback only. No publishing, financial, or personal data. No changes to main branch or production deployments.

## Executive Summary

The proposed authentication architecture is sound, well-aligned with current Cloudflare MCP authorization guidance, and appropriately conservative for the limited collaboration scope. The existing server is a clean, authless Cloudflare remote MCP calculator template with no sensitive functionality yet. Recommendations below strengthen the design before any implementation or staging tests.

**Overall assessment:** Approve the direction. Implement only after the gates in the proposal (and the additional checks listed here) are met, and only on a separate staging Worker.

## Existing Server Code Review

- **Source:** `src/index.ts` (Cloudflare remote-mcp-authless template style).
- Completely unauthenticated. `createMcpHandler` is exported directly; any client that can reach the Worker can call tools.
- Tools currently registered: simple `add` and `calculate` (arithmetic only). No script storage, file access, external API calls, or persistent state.
- Dependencies (`@modelcontextprotocol/server`, `agents`, `zod`) are current enough for the template; pin and audit before adding auth packages.
- `wrangler.jsonc` has observability enabled but no custom routes, secrets, or bindings yet.
- README explicitly documents the authless nature and Cloudflare AI Playground / mcp-remote connection methods.
- Risk today: low (calculator only). Risk after adding creative-script tools without auth: high (script content exposure, unauthorized edits).

**Recommendation:** Leave the existing calculator Worker untouched. Create a new staging Worker (or Workers) for the authenticated MCP server. Do not merge auth changes into the current production calculator until staging passes all release gates.

## Proposal Review vs. Current Cloudflare Documentation

The proposal correctly references the official Cloudflare Agents MCP authorization docs and the Workers OAuth Provider pattern. Key alignments confirmed against the live documentation (as of this review):

- MCP uses a subset of OAuth 2.1.
- Recommended architecture is two Workers:
  1. **Authorization server** (`OAuthAuthorizationServer`) — handles discovery, client registration, `/authorize`, token issuance, PKCE, resource/audience validation.
  2. **Resource server** (MCP) wrapped in `OAuthResourceServer` — publishes protected-resource metadata, returns 401 with discovery pointers, validates tokens via Service Binding on every request, exposes `getMcpAuthContext()` / `ctx.props` to tools.
- Tokens are bound to a specific resource URL. `MCP_SERVER_URL` must match exactly what clients connect to.
- Props passed at `completeAuthorization()` are encrypted and available to the resource server.
- KV namespace required only on the authorization server (`OAUTH_KV`).
- Deny-by-default, no unauthenticated fallback for protected tools.

The proposal’s high-level choices (Cloudflare Workers OAuth Provider + IdP for ChatGPT, separate high-entropy bearer for Grok, secrets only in Cloudflare, no query-string credentials, rate/payload limits, no secrets in logs or GitHub) are correct.

## Specific Recommendations

### 1. Architecture
- Implement the two-Worker pattern exactly as documented. Bind the resource server to the auth server via Service Binding so token validation stays inside Cloudflare’s network.
- Set `issuer`, `resources`, and exact `MCP_SERVER_URL` carefully. Test with both `https` production and `http://localhost` local `.dev.vars`.
- Enable `global_fetch_strictly_public` only if using Client ID Metadata Documents; otherwise keep the surface minimal.

### 2. Identity Restriction (Owner-Only)
- Do **not** rely solely on “any GitHub user” or open Dynamic Client Registration.
- Prefer an identity provider that can supply a stable, immutable subject (e.g., verified Google account belonging to the owner, or a hard-coded allowlist of user IDs / emails checked inside `/authorize` before calling `completeAuthorization()`).
- Store only the minimal props needed (e.g., `userId`, `role: "owner"`). Never store tokens or credentials in props.
- Explicitly reject any other identity with a clear error; log the rejection without sensitive details.

### 3. Grok Bearer Credential
- High-entropy, randomly generated, stored only as a Cloudflare secret, rotated easily, revocable.
- Validate on every request (constant-time comparison preferred). Prefer `Authorization: Bearer <token>` or a custom header if Grok’s MCP client supports it.
- **Action required before coding:** Confirm whether the Grok MCP client can send custom headers or only standard OAuth. If it cannot, options are:
  - Separate lightweight endpoint protected only by the bearer (still behind the same Worker, with its own rate limits).
  - Or a thin authenticated proxy that translates the bearer into an internal call.
- Never accept the credential in query strings, form bodies, or logs.
- Treat the bearer as equivalent to the owner for the limited collaboration tools only.

### 4. Secrets, Logging, and Observability
- All credentials, client secrets, and the Grok bearer live exclusively in Cloudflare secrets / Workers KV (encrypted). Never commit them, never put them in GitHub, shared docs, or environment variables that get logged.
- Disable or heavily scrub authorization headers, request bodies, and tool arguments from logs and analytics. Observability is currently enabled; configure it not to capture sensitive payloads.
- Do not log script contents or collaboration drafts.

### 5. Defense in Depth
- Rate limiting and payload size limits on the MCP endpoint (and any Grok-specific path).
- Disable or password-protect any Cloudflare preview URLs / temporary deployments so they cannot bypass auth.
- Short-lived access tokens; support refresh only if needed and with the same identity checks. Implement revocation (Workers OAuth Provider supports this).
- Scope the tools tightly: only the collaboration tools required for research/scripts/editorial feedback. No general-purpose code execution, no external network calls from tools unless explicitly approved later.
- Input validation with Zod (already used) on every tool argument; reject oversized or unexpected payloads.

### 6. Testing & Release Gates (extend the proposal’s list)
Before any staging deploy that replaces or sits alongside the calculator:
- Missing token → 401 with correct WWW-Authenticate / resource metadata.
- Malformed, expired, revoked, wrong-audience, wrong-resource tokens → rejected.
- Non-owner identity → rejected at authorization server.
- Valid owner token (ChatGPT flow) and valid Grok bearer both succeed for allowed tools and fail for disallowed ones.
- PKCE, redirect URI, and client validation enforced.
- No secrets appear in source, logs, error responses, or Git history.
- Rollback path tested (previous Worker version or separate calculator remains available).
- Both real clients (ChatGPT MCP + Grok) exercised end-to-end against staging.
- Load / abuse testing for rate limits.

Owner explicit approval required before any production merge or secret creation for paid AI calls.

### 7. Operational Notes
- Pin exact versions of `@cloudflare/workers-oauth-provider`, `@modelcontextprotocol/server`, and `agents` after verifying current interfaces (the docs note they evolve).
- Document the staging URLs, secret names, and rotation procedure in a private location (not this repo).
- Keep the collaboration surface minimal: tools that read/write scripts or give editorial feedback should still require the authenticated context and should not persist data outside the owner’s control.

## Conclusion

The ChatGPT proposal is a solid, standards-aligned starting point that matches the official Cloudflare MCP authorization model. The existing calculator code is clean but must remain isolated from the authenticated path until staging is proven. With the identity restrictions, Grok credential handling, logging hygiene, and extended test gates above, the design supports the stated goal of secure creative collaboration limited to research, scripts, and editorial feedback.

No implementation has been performed. No main-branch changes or deployments were made. Ready for owner review and subsequent staging implementation on this branch or a follow-on branch.

---
*Review performed independently of the proposal author. Recommendations only; implementation remains the owner’s responsibility.*
