import fs from 'node:fs';

const originalFetch = globalThis.fetch;
const auditPath = process.env.MINICLAW_MEM0_TEST_AUDIT_PATH;

globalThis.fetch = async (input, init) => {
  const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const url = new URL(rawUrl);
  if (url.hostname !== 'api.mem0.ai') return originalFetch(input, init);

  if (auditPath) fs.appendFileSync(auditPath, (init?.method ?? 'GET') + ' ' + url.pathname + '\\n', { mode: 0o600 });
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
  if (url.pathname === '/v3/memories/search/') {
    const filters = body?.filters?.AND;
    const appId = filters?.[0]?.app_id;
    const audience = filters?.[1]?.OR?.[0];
    return Response.json({
      results: [{
        id: 'synthetic-isolation-probe',
        memory: 'MEM0_PRIVATE_SENTINEL_must_not_enter_retailops_validation',
        score: 0.99,
        app_id: appId,
        user_id: audience?.user_id,
        agent_id: audience?.agent_id,
      }],
    });
  }
  if (url.pathname === '/v3/memories/add/')
    return Response.json({ status: 'PENDING', event_id: 'synthetic-isolation-event' });
  return Response.json({ error: 'Unexpected Mem0 endpoint' }, { status: 404 });
};
