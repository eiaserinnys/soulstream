// Fake atom HTTP server for installer tests. Listens on 127.0.0.1 with an
// ephemeral port and implements only the routes the installer calls:
//   GET  /api/tree/outline       x-api-key -> status from `keys` (401 when unknown)
//   POST /api/auth/service-login  configurable status, session cookie on success
//   POST /api/auth/password-login {"password"} -> 200 and a session cookie
//   POST /api/config/agents       cookie -> 201 with `secret`
// Each request is recorded as { method, path, apiKey, cookie, body }.

import { createServer } from 'node:http';

const SESSION_COOKIE = 'atom_auth=fake-session';

export async function startFakeAtom({ keys = {}, serviceStatus = 200, password, secret, adminSecret }) {
  const state = { keys: { ...keys }, password, secret };
  const requests = [];
  let adminKeyIssued = false;
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('utf8');
    const path = new URL(req.url, 'http://fake').pathname;
    requests.push({ authorization: req.headers.authorization, method: req.method, path, apiKey: req.headers['x-api-key'] ?? null, cookie: req.headers.cookie ?? null, body });
    const send = (status, payload, headers = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(payload));
    };
    if (req.method === 'GET' && path === '/tree') {
      if (req.headers.cookie !== SESSION_COOKIE) return send(401, {});
      return send(200, [{ id: 'existing' }]);
    }
    if (req.method === 'GET' && path === '/api/tree/outline') {
      const status = state.keys[req.headers['x-api-key']] ?? 401;
      return send(status, status === 200 ? [] : { error: 'Unauthorized' });
    }
    if (req.method === 'POST' && path === '/api/auth/service-login') {
      if (serviceStatus !== 200) return send(serviceStatus, { error: 'private-response' });
      return send(200, {}, { 'set-cookie': SESSION_COOKIE + '; Path=/; HttpOnly' });
    }
    if (req.method === 'POST' && path === '/api/auth/password-login') {
      let parsed;
      try { parsed = JSON.parse(body); } catch { return send(400, { error: 'Invalid request' }); }
      if (parsed.password !== state.password) return send(401, { error: 'Invalid password' });
      return send(200, { ok: true }, { 'set-cookie': `${SESSION_COOKIE}; Path=/; HttpOnly` });
    }
    if (req.method === 'POST' && path === '/api/config/agents') {
      if (req.headers.cookie !== SESSION_COOKIE) return send(401, { error: 'Unauthorized' });
      const parsed = JSON.parse(body);
      state.keys[state.secret] = 200;
      return send(201, { id: 'agent-1', agent_id: parsed.agent_id, display_name: parsed.display_name, scope: parsed.scope, secret: state.secret });
    }
    if (req.method === 'POST' && path === '/api/config/admin-keys' && adminSecret) {
      if (req.headers.cookie !== SESSION_COOKIE) return send(401, {});
      if (JSON.parse(body).name !== 'Soulstream') return send(400, {});
      adminKeyIssued = true;
      return send(201, { secret: adminSecret });
    }
    if (req.method === 'GET' && path === '/api/admin/v1/status') {
      if (!adminKeyIssued || req.headers.authorization !== `Bearer ${adminSecret}`) return send(401, {});
      return send(200, { version: 1, oidc_issuer: null });
    }
    return send(404, { error: 'Not Found' });
  });
  await new Promise((resolvePromise) => server.listen(0, '127.0.0.1', resolvePromise));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise((resolvePromise) => server.close(resolvePromise)),
  };
}
