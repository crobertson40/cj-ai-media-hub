# CJ AI Media Hub — authentication proposal

Scope: creative script collaboration only. No publishing, financial or personal data.

## Proposed design
- ChatGPT: standards-compliant MCP OAuth with Cloudflare Workers OAuth Provider and an identity provider. Restrict sign-in to the owner's verified immutable identity, not arbitrary GitHub users.
- Grok: separately scoped, revocable high-entropy bearer credential if its custom headers support it. Validate server-side on every request. Do not accept credentials in query strings.
- Keep credentials in Cloudflare secrets, never GitHub or shared documents. Do not log authorization headers or script contents.
- Deny by default; no unauthenticated fallback for collaboration tools. Apply rate and payload limits. Disable preview URLs or protect them identically.
- Keep the existing calculator deployment unchanged until a separate staging deployment passes tests.

## Required implementation review
Use current Cloudflare MCP authorization documentation: https://developers.cloudflare.com/agents/model-context-protocol/protocol/authorization/ . Verify package versions and SDK interfaces before coding. Confirm OAuth discovery, PKCE, audience/resource validation, token expiry and revocation. Verify Grok header compatibility.

## Release gates
Test missing, malformed, expired, revoked and wrong-audience tokens; reject non-owner sign-in; test both real clients; verify no secrets in source or logs; test rollback. Owner approval before production merge. No API keys or paid AI calls until explicitly approved.

Status: design only; no authentication implemented or tested yet.
