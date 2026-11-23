// Sign-in for the hosted service: the OAuth 2.1 resource server for /mcp and the page's API.
// The server never signs anyone in. An authorization server does (an Amazon Cognito user pool, with dynamic client
// registration and resource binding turned on; any OAuth 2.1 server that issues JWT access tokens works), and this
// checks the access token it issued on every request:
//   - signed by the issuer's published keys (RS256), from the issuer, not expired,
//   - issued for this server: its audience is the MCP URL (RFC 8707, so a token for another API is refused),
//   - an access token, not an ID token (Cognito's token_use), carrying the scope when one is required.
// Without a token the answer is 401 with a WWW-Authenticate header that points at the protected resource metadata
// (RFC 9728) served here, which names the authorization server: how an MCP client finds where to sign in.
// The SDK's own middleware does the challenge and the checks' order; jose (the SDK's own dependency) verifies.
//
// Set by the environment (README, Configuration). With AUTH_ISSUER unset the server is the local, single-user one
// and none of this applies (server/local.js guards it instead).
import express from 'express';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import { getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { InvalidTokenError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { LOCAL_USER } from './projects.js';

const url = (name, value) => {
  let u = null;
  try { u = new URL(value); } catch { /* not a URL */ }
  if (!u || (u.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(u.hostname)) || u.hash) throw new Error(`${name} must be an https URL (http only on localhost) without a fragment: got "${value}".`);
  return value.replace(/\/$/, '');
};

// The hosted configuration from the environment, or null for the local server.
//   AUTH_ISSUER    the authorization server's issuer, exactly as its tokens' iss claim has it
//                  (Cognito: https://cognito-idp.<region>.amazonaws.com/<user pool id>)
//   MCP_URL        this server's public MCP URL, exactly as a user types it into their client (https://…/mcp):
//                  the audience every token must carry
//   AUTH_JWKS_URI  where the issuer publishes its signing keys; default <issuer>/.well-known/jwks.json (Cognito's)
//   AUTH_SCOPE     a scope every token must carry (Cognito: <resource server identifier>/<scope name>); optional
//   AUTH_CLIENT_ID the page's own app client (public, no secret: authorization code with PKCE); with AUTH_DOMAIN
//   AUTH_DOMAIN    where the page sends the user to sign in (Cognito's managed login:
//                  https://<prefix>.auth.<region>.amazoncognito.com); with AUTH_CLIENT_ID. Without the two, the page
//                  offers no sign-in, and the server still takes an MCP client's tokens.
export function authConfig(env = process.env) {
  if (!env.AUTH_ISSUER) return null;
  if (!env.MCP_URL) throw new Error('AUTH_ISSUER is set, so MCP_URL must be too: the public URL of /mcp, which every token must be issued for.');
  if (!env.AUTH_CLIENT_ID !== !env.AUTH_DOMAIN) throw new Error('AUTH_CLIENT_ID and AUTH_DOMAIN go together: the page signs in with its app client at the sign-in domain.');
  const issuer = url('AUTH_ISSUER', env.AUTH_ISSUER), resource = url('MCP_URL', env.MCP_URL);
  const page = env.AUTH_CLIENT_ID ? { clientId: env.AUTH_CLIENT_ID, domain: url('AUTH_DOMAIN', env.AUTH_DOMAIN) } : null;
  return { issuer, resource, jwksUri: env.AUTH_JWKS_URI ? url('AUTH_JWKS_URI', env.AUTH_JWKS_URI) : `${issuer}/.well-known/jwks.json`, scope: env.AUTH_SCOPE || null, page };
}

// What the page needs to sign in (src/lib/auth.js), for GET /api/auth/config, which answers without a token: the
// local server has no sign-in; the hosted one names its sign-in domain, the page's client, the resource the tokens
// are issued for and the scope they carry, and billing: true when paid plans are on (server/billing.js), or, with no
// page client, offers the page no sign-in.
export function pageAuth(cfg, { billing = false } = {}) {
  if (!cfg) return { mode: 'local' };
  if (!cfg.page) return { mode: 'hosted' };
  return { mode: 'hosted', domain: cfg.page.domain, clientId: cfg.page.clientId, resource: cfg.resource, scope: cfg.scope,
    ...(billing ? { billing: true } : {}) };
}

// GET /auth/config, for the server's /api router (mounted before the token guard). cfg: authConfig's, null for local.
export function pageAuthRouter(cfg, options) {
  const body = pageAuth(cfg, options), router = express.Router();
  router.get('/auth/config', (req, res) => res.set('Cache-Control', 'no-cache').json(body));
  return router;
}

// Checks an access token: { verifyAccessToken(token) } for the SDK's middleware, which resolves to who is calling
// ({ token, clientId, scopes, expiresAt, resource, extra: { sub, username } }) or throws InvalidTokenError. username
// is Cognito's own name for the user (null without one), which deleting the account deletes (server/cognito.js).
// keys: the key lookup, by default the issuer's published set (fetched once, then on an unknown key id).
export function tokenVerifier(cfg, keys = createRemoteJWKSet(new URL(cfg.jwksUri))) {
  return {
    async verifyAccessToken(token) {
      let claims;
      try {
        ({ payload: claims } = await jwtVerify(token, keys, { issuer: cfg.issuer, audience: cfg.resource, algorithms: ['RS256'], requiredClaims: ['exp', 'sub', 'aud'] }));
      } catch (e) {
        // why, without the token: a bad signature, the wrong issuer or audience, expired
        throw new InvalidTokenError(e?.code === 'ERR_JWT_EXPIRED' ? 'Token has expired' : 'Token is not valid for this server');
      }
      if (claims.token_use !== undefined && claims.token_use !== 'access') throw new InvalidTokenError('Not an access token');
      // The PGlite fallback can share a directory with the local server, whose user id is reserved.
      if (typeof claims.sub !== 'string' || !claims.sub || claims.sub === LOCAL_USER) {
        throw new InvalidTokenError('Token has no valid subject');
      }
      return {
        token, clientId: String(claims.client_id ?? claims.azp ?? ''), scopes: typeof claims.scope === 'string' ? claims.scope.split(' ').filter(Boolean) : [],
        expiresAt: claims.exp, resource: new URL(cfg.resource),
        extra: { sub: claims.sub, username: typeof claims.username === 'string' && claims.username ? claims.username : null },
      };
    },
  };
}

// Hosted mode's two pieces: metadata, a router for the app's root that serves the protected resource metadata (at
// the well-known path for the MCP URL's own path, and at the bare one); and guard, the middleware for /mcp and /api.
export function hostedAuth(cfg, keys) {
  if (!cfg) return null;
  const metadataUrl = getOAuthProtectedResourceMetadataUrl(new URL(cfg.resource));
  const document = {
    resource: cfg.resource,
    authorization_servers: [cfg.issuer],
    bearer_methods_supported: ['header'],
    ...(cfg.scope ? { scopes_supported: [cfg.scope] } : {}),
    resource_name: 'Heat sink designer',
  };
  const metadata = express.Router();
  const serve = (req, res) => res.set({ 'Cache-Control': 'public, max-age=3600', 'Access-Control-Allow-Origin': '*' }).json(document);
  metadata.get(new URL(metadataUrl).pathname, serve);
  metadata.get('/.well-known/oauth-protected-resource', serve);
  const guard = requireBearerAuth({ verifier: tokenVerifier(cfg, keys), requiredScopes: cfg.scope ? [cfg.scope] : [], resourceMetadataUrl: metadataUrl, expectedResource: new URL(cfg.resource) });
  return { metadata, guard, metadataUrl, config: cfg };
}
