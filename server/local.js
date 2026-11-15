// This machine only, for every route that reads or changes anything (/api, /mcp): the Host header must name this
// machine (no DNS rebinding) and a browser's Origin, when it sends one, must be this machine too (no other site's page
// can post to it). The loopback binding (server.js HOST) is the first line; this holds if that binding is widened.
import { localhostHostValidation } from '@modelcontextprotocol/sdk/server/middleware/hostHeaderValidation.js';

const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export function localOrigin(req, res, next) {
  const o = req.headers.origin;
  if (o) { let host = null; try { host = new URL(o).hostname; } catch { /* not a URL */ } if (!LOCAL.has(host)) return res.status(403).json({ error: 'Origin not allowed.' }); }
  next();
}

export const localOnly = () => [localhostHostValidation(), localOrigin];
