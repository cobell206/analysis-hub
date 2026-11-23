// Deleting a person's sign-in from the Amazon Cognito user pool that issues the hosted service's tokens (server/auth.js,
// AUTH_ISSUER), for DELETE /api/me. AdminDeleteUser on Cognito's JSON API, called directly (there is no Cognito SDK
// here): a POST to the pool's regional endpoint, signed with Signature Version 4 by @smithy/signature-v4, with the
// server's own AWS credentials from @aws-sdk/credential-provider-node's chain (the Lambda function's role hosted; the
// environment or a profile elsewhere). Both packages come with @aws-sdk/dsql-signer. The function's role may call it
// on its own pool only (infra/lib/api-stack.js).
import { createHash, createHmac } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { defaultProvider } from '@aws-sdk/credential-provider-node';
import { SignatureV4 } from '@smithy/signature-v4';

export const ADMIN_DELETE_USER = 'AWSCognitoIdentityProviderService.AdminDeleteUser';

// The pool an issuer names, https://cognito-idp.<region>.amazonaws.com/<pool id>: { region, poolId }, or null.
export function cognitoPool(issuer) {
  const m = /^https:\/\/cognito-idp\.([a-z0-9-]+)\.amazonaws\.com\/([\w-]+)$/.exec(String(issuer ?? ''));
  return m ? { region: m[1], poolId: m[2] } : null;
}

// SHA-256 on node's crypto, as the signer asks for it: with a key, an HMAC.
export class Sha256 {
  constructor(secret) { this.hash = secret ? createHmac('sha256', secret) : createHash('sha256'); }
  update(data) { this.hash.update(data); }
  async digest() { return new Uint8Array(this.hash.digest()); }
}

// The signed request that deletes `username` from the pool, not sent: { url, method, headers, body }.
// credentials: { accessKeyId, secretAccessKey, sessionToken? } or a function that resolves to them.
export async function adminDeleteUserRequest({ region, poolId }, username, { credentials, date = new Date() }) {
  const host = `cognito-idp.${region}.amazonaws.com`, body = JSON.stringify({ UserPoolId: poolId, Username: username });
  const signer = new SignatureV4({ service: 'cognito-idp', region, credentials, sha256: Sha256 });
  const { headers } = await signer.sign({
    method: 'POST', protocol: 'https:', hostname: host, path: '/', query: {}, body,
    headers: { host, 'content-type': 'application/x-amz-json-1.1', 'x-amz-target': ADMIN_DELETE_USER },
  }, { signingDate: date });
  return { url: `https://${host}/`, method: 'POST', headers, body };
}

// Cognito's answers worth asking again: too many requests at once, and its own failures (5xx)
const THROTTLED = new Set(['TooManyRequestsException', 'ThrottlingException', 'LimitExceededException']);
export const RETRIES = 2;
// the wait before each retry, in ms: about a quarter second, then a second
const backoff = (attempt) => 250 * 4 ** attempt + Math.floor(Math.random() * 100);

// deleteSignIn(username) for the pool the issuer names: resolves once the user is gone (one already gone counts),
// throws otherwise. Throttling, Cognito's own failures (5xx), a timeout or a failed connection are tried RETRIES more
// times, each freshly signed, after a backoff; any other refusal is final. credentials, fetch and sleep stand in for
// the real ones in the tests.
export function cognitoSignIn(issuer, { credentials = defaultProvider(), fetch = globalThis.fetch, sleep = delay, timeout = 5000 } = {}) {
  const pool = cognitoPool(issuer);
  return async (username) => {
    if (!pool) throw new Error('The sign-in is not a Cognito user pool.');
    if (typeof username !== 'string' || !username) throw new Error('The token names no Cognito user.');
    for (let attempt = 0; ; attempt++) {
      // (fetch writes the host from the URL, the same one signed)
      const { url, method, headers: { host, ...headers }, body } = await adminDeleteUserRequest(pool, username, { credentials });
      let res;
      try {
        res = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(timeout) });
      } catch (e) {
        if (attempt === RETRIES) throw e;
        await sleep(backoff(attempt));
        continue;
      }
      if (res.ok) return;
      const answer = await res.json().catch(() => ({}));
      // (__type may carry a namespace before a #)
      const type = String(answer.__type ?? '').split('#').pop();
      if (type === 'UserNotFoundException') return;
      if (attempt === RETRIES || !(res.status >= 500 || res.status === 429 || THROTTLED.has(type))) {
        throw new Error(`Cognito answered ${res.status}: ${answer.__type ?? ''} ${answer.message ?? answer.Message ?? ''}`.trim());
      }
      await sleep(backoff(attempt));
    }
  };
}
