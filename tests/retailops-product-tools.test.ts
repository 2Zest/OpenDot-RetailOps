import { once } from 'node:events';
import { createServer } from 'node:http';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vitest';
import {
  openRetailOpsDatabase,
  SqliteBatchRepository,
  SqliteEvidenceRepository,
  SqlitePolicyRepository,
  SqliteProductRepository,
  SqlitePublicHistoryRepository,
} from '../apps/retailops/dist/index.js';
import { importPublicHistory } from '../apps/retailops/dist/application/use-cases/import-public-history.js';

async function waitFor(
  check: () => Promise<boolean> | boolean,
  timeoutMs = 30_000,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('RetailOps Product Runtime assertion timed out');
}

function seedRetailOpsDatabase(file: string, approvedSnapshotDirectory?: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const database = openRetailOpsDatabase(file);
  try {
    const evidence = {
      contractVersion: '0.3.0',
      id: 'evidence-retailops-runtime-fixture',
      snapshotId: 'snapshot-retailops-runtime-fixture',
      locator: 'fixture/product-record',
      observedAt: '2026-11-30T00:00:00Z',
      sourceKind: 'SIMULATED',
      scenarioId: 'scenario-retailops-runtime-fixture',
      seed: 'retailops-runtime-fixture-seed',
      generatorVersion: 'fixture-v1',
    };
    const product = {
      contractVersion: '0.3.0',
      id: 'product-retailops-runtime-fixture',
      baseUnitCode: 'EACH',
      evidenceIds: [evidence.id],
    };
    const batch = {
      contractVersion: '0.3.0',
      id: 'batch-retailops-runtime-fixture',
      productId: product.id,
      expiry: {
        basis: 'DATE_ONLY',
        value: '2026-12-31',
        timeZone: 'UTC',
      },
      qualityStatus: 'PASS',
      stockBalance: {
        physicalOnHand: { value: '8', unitCode: 'EACH' },
        unavailable: { value: '1', unitCode: 'EACH' },
        availableToSell: { value: '6', unitCode: 'EACH' },
        reserved: { value: '1', unitCode: 'EACH' },
      },
      evidenceIds: [evidence.id],
    };
    const policy = {
      contractVersion: '0.3.0',
      id: 'policy-retailops-runtime-fixture',
      revision: 'policy-fixture-v1',
      evidenceIds: [evidence.id],
    };
    new SqliteEvidenceRepository(database).save(evidence);
    new SqliteProductRepository(database).save(product);
    new SqliteBatchRepository(database).save(batch);
    new SqlitePolicyRepository(database).save(policy);

    if (approvedSnapshotDirectory) {
      const extraction = JSON.parse(
        fs.readFileSync(
          path.join(approvedSnapshotDirectory, 'extraction-manifest.json'),
          'utf8',
        ),
      ) as Record<string, any>;
      const downloads = JSON.parse(
        fs.readFileSync(
          path.join(approvedSnapshotDirectory, 'download-manifest.json'),
          'utf8',
        ),
      ) as Record<string, any>;
      if (
        extraction.revision !== 'c374e85975c82816c495acfa904cc55ab14a47d3' ||
        extraction.dataset !== 'Dingdong-Inc/FreshRetailNet-50K'
      )
        throw new Error('Approved FreshRetailNet revision mismatch');
      const history = new SqlitePublicHistoryRepository(database);
      let selectedSkuId: number | undefined;
      let trainingLastDate = '';
      for (const split of ['train', 'eval'] as const) {
        const coverage = extraction.coverage?.[split];
        const download = downloads.downloads?.find(
          (item: Record<string, any>) => item.split === split,
        );
        if (!coverage || !download)
          throw new Error('Fixed FreshRetailNet split manifest unavailable');
        const fileName =
          split === 'train' ? 'train-store-0.jsonl' : 'eval-store-0.jsonl';
        const snapshotJsonl = fs.readFileSync(
          path.join(approvedSnapshotDirectory, fileName),
        );
        const manifest = {
          contractVersion: '0.3.0',
          dataset: extraction.dataset,
          datasetRevision: extraction.revision,
          license: extraction.license,
          sourceSplit: split,
          sourcePath: download.source_path,
          sourceBytes: download.local_parquet_bytes,
          sourceLfsObjectSha256: download.lfs_oid_sha256,
          sourceResponseBodySha256: download.http_response_body_sha256,
          sourceLocalFileSha256: download.local_parquet_sha256,
          rowCount: coverage.row_count,
          selectedStoreId: coverage.store_id,
          selectedSkuCount: coverage.sku_count,
          firstDate: coverage.first_date,
          lastDate: coverage.last_date,
          snapshotJsonlSha256: createHash('sha256')
            .update(snapshotJsonl)
            .digest('hex'),
        };
        const imported = importPublicHistory({ manifest, snapshotJsonl }, history);
        if (imported.status !== 'IMPORTED')
          throw new Error(
            'Approved FreshRetailNet import rejected: ' +
              JSON.stringify(imported.issues),
          );
        if (split === 'train') {
          const first = JSON.parse(
            snapshotJsonl.toString('utf8').split('\n', 1)[0]!,
          ) as { product_id: number };
          selectedSkuId = first.product_id;
          trainingLastDate = coverage.last_date;
        }
      }
      if (selectedSkuId === undefined || !trainingLastDate)
        throw new Error('Fixed FreshRetailNet training selection unavailable');
      const sourceEnd = trainingLastDate;
      const sourceStart = new Date(
        Date.parse(sourceEnd + 'T00:00:00.000Z') - 3 * 86_400_000,
      )
        .toISOString()
        .slice(0, 10);
      const tomorrow = new Date(
        Date.parse(new Date().toISOString().slice(0, 10) + 'T00:00:00.000Z') +
          86_400_000,
      )
        .toISOString()
        .slice(0, 10);
      const dayAfter = new Date(
        Date.parse(tomorrow + 'T00:00:00.000Z') + 86_400_000,
      )
        .toISOString()
        .slice(0, 10);
      return {
        storeId: 0,
        skuId: selectedSkuId,
        sourceWindow: { start: sourceStart, end: sourceEnd },
        targetWindow: { start: tomorrow, end: dayAfter },
      };
    }
  } finally {
    database.close();
    fs.chmodSync(file, 0o600);
  }
}

test('Product Runtime exposes only authorized RetailOps reads and persists the tool trace (synthetic Provider)', async () => {
  const root = fs.mkdtempSync(path.join('/tmp', 'retailops-product-tools-'));
  const repository = process.cwd();
  const providerRequests: Record<string, any>[] = [];
  const observedToolResults: string[] = [];
  const runtimeEnv: Record<string, string> = {
    MINICLAW_MEM0_TEST_AUDIT_PATH: path.join(root, 'mem0-isolation-audit.jsonl'),
  };
  let approvedHistory:
    | ReturnType<typeof seedRetailOpsDatabase>
    | undefined;
  let webPort = 0;
  let origin = '';
  let child: ChildProcess | undefined;
  let cookie = '';
  const provider = createServer(async (request, response) => {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw) as Record<string, any>;
    providerRequests.push(body);
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const toolResults = messages.filter(
      (message: Record<string, unknown>) => message.role === 'tool',
    );
    const toolNames = ((body.tools ?? []) as Record<string, any>[]).map(
      (tool) => tool.function?.name,
    );
    expect([...toolNames].sort()).toEqual([
      'retailops_estimate_demand',
      'retailops_get_batch',
      'retailops_get_product',
      'retailops_measure_markdown',
    ]);
    observedToolResults.splice(
      0,
      observedToolResults.length,
      ...toolResults.map((message: Record<string, unknown>) =>
        String(message.content ?? ''),
      ),
    );
    const calls = [
      {
        name: 'retailops_get_product',
        args: { productId: 'product-retailops-runtime-fixture' },
      },
      {
        name: 'retailops_get_product',
        args: { productId: 'product-outside-retailops-fixture' },
      },
      {
        name: 'retailops_get_batch',
        args: { batchId: 'batch-retailops-runtime-fixture' },
      },
      {
        name: 'retailops_estimate_demand',
        args: {
          storeId: approvedHistory?.storeId ?? 7,
          skuId: approvedHistory?.skuId ?? 42,
          method: 'HISTORICAL_MEAN',
          sourceWindow: approvedHistory?.sourceWindow ?? {
            start: '2026-11-26',
            end: '2026-11-29',
          },
          targetWindow: approvedHistory?.targetWindow ?? {
            start: '2026-12-01',
            end: '2026-12-02',
          },
        },
      },
      {
        name: 'retailops_measure_markdown',
        args: {
          batchId: 'batch-retailops-runtime-fixture',
          policyId: 'policy-retailops-runtime-fixture',
          policyRevision: 'policy-fixture-v1',
        },
      },
      {
        name: 'read_personal_memory',
        args: { query: 'should not be registered' },
      },
      {
        name: 'retailops_delete_product',
        args: { productId: 'product-retailops-runtime-fixture' },
      },
    ];
    const nextCall = calls[toolResults.length];
    const delta = nextCall
      ? {
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: 'retailops-validation-call-' + toolResults.length,
              type: 'function',
              function: {
                name: nextCall.name,
                arguments: JSON.stringify(nextCall.args),
              },
            },
          ],
        }
      : {
          role: 'assistant',
          content: 'RETAILOPS_PRODUCT_TOOL_TRACE_COMPLETE',
        };
    const packet = (value: unknown, finish: string | null) =>
      'data: ' +
      JSON.stringify({
        id: 'retailops-synthetic-completion',
        object: 'chat.completion.chunk',
        created: 1,
        model: 'retailops-fixture-model',
        choices: [{ index: 0, delta: value, finish_reason: finish }],
      }) +
      '\n\n';
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(
      packet(delta, null) +
        packet({}, 'tool_calls' in delta ? 'tool_calls' : 'stop') +
        'data: [DONE]\n\n',
    );
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const providerPort = (provider.address() as net.AddressInfo).port;

  async function request(url: string, method = 'GET', body?: unknown) {
    const response = await fetch(origin + url, {
      method,
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(10_000),
    });
    return {
      status: response.status,
      body: (await response.json()) as Record<string, any>,
      response,
    };
  }

  async function start() {
    let listening = false;
    child = spawn(
      process.execPath,
      [
        '--import',
        path.join(repository, 'tests/helpers/announce-listening.mjs'),
        '--import',
        path.join(repository, 'tests/helpers/mem0-private-isolation-fetch-hook.mjs'),
        path.join(repository, 'dist/index.js'),
      ],
      {
        cwd: root,
        env: {
          PATH: process.env.PATH,
          HOME: path.join(root, 'home'),
          WEB_PORT: String(webPort),
          TZ: 'UTC',
          MINICLAW_WEB_BIND_LOOPBACK: 'true',
          MINICLAW_DURABLE_RUNTIME: 'true',
          PLUGIN_AUTO_SCAN: 'false',
          ...runtimeEnv,
        },
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      },
    );
    child.stdout?.on('data', () => {});
    child.stderr?.on('data', () => {});
    child.on('message', (raw: unknown) => {
      const value = raw as {
        type?: string;
        pid?: number;
        root?: string;
        port?: number;
      };
      if (
        value.type !== 'miniclaw_fixture_listening_v1' ||
        value.pid !== child?.pid ||
        value.root !== root ||
        !Number.isInteger(value.port) ||
        value.port! <= 0 ||
        value.port! > 65535 ||
        (webPort !== 0 && value.port !== webPort)
      )
        return;
      webPort = value.port!;
      origin = 'http://127.0.0.1:' + webPort;
      listening = true;
    });
    await waitFor(async () => {
      if (child?.exitCode !== null && child?.exitCode !== undefined)
        throw new Error('Product server exited with code ' + child.exitCode);
      if (!listening) return false;
      try {
        return (await request('/api/health')).status === 200;
      } catch {
        return false;
      }
    }, 120_000);
  }

  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const current = child;
    const closed = once(current, 'close');
    current.kill('SIGTERM');
    const timer = setTimeout(() => current.kill('SIGKILL'), 10_000);
    await closed;
    clearTimeout(timer);
    child = undefined;
  }

  try {
    for (const directory of [
      path.join(root, 'home'),
      path.join(root, 'config'),
    ])
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(root, 'config/default-groups.json'), '[]');
    fs.symlinkSync(
      path.join(repository, 'node_modules'),
      path.join(root, 'node_modules'),
      'dir',
    );
    fs.symlinkSync(
      path.join(repository, 'container'),
      path.join(root, 'container'),
      'dir',
    );
    approvedHistory = seedRetailOpsDatabase(
      path.join(root, 'data/retailops/retailops.sqlite'),
      process.env.RETAILOPS_APPROVED_SNAPSHOT_DIR,
    );

    await start();
    const setup = await request('/api/auth/setup', 'POST', {
      username: 'retailops_admin_fixture',
      password: 'Fixture9!' + randomBytes(24).toString('hex'),
    });
    expect(setup.status).toBe(201);
    cookie = setup.response.headers.get('set-cookie')!.split(';')[0];
    const mem0Credential = await request(
      '/api/mem0-private/credential',
      'PUT',
      { apiKey: 'synthetic-mem0-isolation-test-only' },
    );
    expect(mem0Credential.status).toBe(200);
    const mem0Settings = await request('/api/mem0-private');
    expect(mem0Settings.status).toBe(200);
    const mem0Dots = (mem0Settings.body.dots ?? []) as {
      id: string;
      policy?: unknown;
    }[];
    expect(mem0Dots.length).toBeGreaterThan(0);
    for (const dot of mem0Dots) {
      const policy = await request(
        '/api/mem0-private/dots/' + encodeURIComponent(dot.id),
        'PUT',
        { enabled: true, recallEnabled: true, captureEnabled: true },
      );
      expect(policy.status).toBe(200);
    }
    const configured = await request('/api/config/claude/providers', 'POST', {
      name: 'Synthetic RetailOps Product Provider',
      type: 'third_party',
      anthropicBaseUrl: 'http://127.0.0.1:' + providerPort + '/v1',
      anthropicApiKey: 'synthetic-provider-fixture-only',
      anthropicModel: 'retailops-fixture-model',
      customEnv: { MINICLAW_MODEL_API: 'openai-completions' },
    });
    expect(configured.status).toBe(201);
    const providerId = configured.body.id as string;
    expect(providerId).toBeTruthy();
    runtimeEnv.MINICLAW_RETAILOPS_VALIDATION_MODE = 'true';
    runtimeEnv.MINICLAW_RETAILOPS_READ_STORE_IDS = String(
      approvedHistory?.storeId ?? 7,
    );
    runtimeEnv.MINICLAW_RETAILOPS_VALIDATION_SCOPE = JSON.stringify({
      storeId: approvedHistory?.storeId ?? 7,
      skuId: approvedHistory?.skuId ?? 42,
      productId: 'product-retailops-runtime-fixture',
      batchId: 'batch-retailops-runtime-fixture',
      policyId: 'policy-retailops-runtime-fixture',
      policyRevision: 'policy-fixture-v1',
    });
    runtimeEnv.MINICLAW_RETAILOPS_VALIDATION_PROVIDER_ID = providerId;
    runtimeEnv.MINICLAW_RETAILOPS_VALIDATION_MODEL_ID =
      'retailops-fixture-model';
    runtimeEnv.MINICLAW_RETAILOPS_VALIDATION_API = 'openai-completions';
    runtimeEnv.MINICLAW_RETAILOPS_VALIDATION_BASE_URL =
      'http://127.0.0.1:' + providerPort + '/v1';
    await stop();
    await start();
    const groups = (await request('/api/groups')).body.groups as Record<
      string,
      { folder: string }
    >;
    const jid = Object.keys(groups).find((value) => value.startsWith('web:'))!;
    const created = await request(
      '/api/groups/' + encodeURIComponent(jid) + '/sessions',
      'POST',
      {
        name: 'RetailOps read tool fixture',
        requestId: randomUUID(),
        runtime: 'node-durable',
      },
    );
    expect(created.status).toBe(200);
    const sessionId = created.body.session.id as string;
    expect(created.body.session.runtime_kind).toBe('pi-durable');

    const admitted = await request('/api/messages', 'POST', {
      chatJid: jid,
      agentId: sessionId,
      requestId: randomUUID(),
      content: 'Read the authorized RetailOps product fixture.',
      followUpBehavior: 'queue',
    });
    expect(admitted.status).toBe(200);
    const runtimeUrl =
      '/api/groups/' +
      encodeURIComponent(jid) +
      '/sessions/' +
      sessionId +
      '/runtime';
    await waitFor(async () =>
      (await request(runtimeUrl)).body.inputs?.some(
        (input: Record<string, unknown>) => input.state === 'completed',
      ),
    );
    expect(providerRequests).toHaveLength(8);
    const retailBudget = JSON.parse(
      fs.readFileSync(
        path.join(
          root,
          'data/db/retailops/retail-04/model-budgets/instance.json',
        ),
        'utf8',
      ),
    ) as { calls: { state: string; modelId: string }[] };
    expect(retailBudget.calls).toHaveLength(providerRequests.length);
    expect(retailBudget.calls.every((call) => call.state === 'confirmed')).toBe(
      true,
    );
    expect(
      retailBudget.calls.every(
        (call) => call.modelId === 'retailops-fixture-model',
      ),
    ).toBe(true);
    expect(observedToolResults).toHaveLength(7);
    expect(observedToolResults[0]).toContain('FOUND');
    expect(observedToolResults[0]).toContain(
      'product-retailops-runtime-fixture',
    );
    expect(observedToolResults[0]).toContain('SIMULATED');
    expect(observedToolResults[0]).not.toContain('FIXTURE_SECRET');
    expect(observedToolResults[1]).toMatch(/invalid|literal|schema|tool/iu);
    expect(observedToolResults[2]).toContain('FOUND');
    expect(observedToolResults[2]).toContain('batch-retailops-runtime-fixture');
    if (approvedHistory) {
      const demandResult = JSON.parse(observedToolResults[3]!) as Record<
        string,
        any
      >;
      expect(demandResult.status).toBe('COMPLETED');
      expect(demandResult.estimate.status).toBe('ESTIMATED');
      expect(demandResult.estimate.value).toEqual(expect.any(Number));
      expect(demandResult.estimate.inputRowCount).toBe(4);
      expect(demandResult.estimate.sourceCoverage).toMatchObject({
        declaredDateCount: 4,
        observedDateCount: 4,
        coverageRate: 1,
        missingDates: [],
      });
      expect(demandResult.provenance.manifest.datasetRevision).toBe(
        'c374e85975c82816c495acfa904cc55ab14a47d3',
      );
    } else {
      expect(observedToolResults[3]).toContain('DATA_SOURCE_UNAVAILABLE');
    }
    const markdownResult = JSON.parse(observedToolResults[4]!) as Record<
      string,
      any
    >;
    expect(markdownResult.status).toBe('PROPOSAL');
    expect(markdownResult.dataClassification).toBe('SIMULATED');
    expect(markdownResult.sourceKinds).toEqual(['SIMULATED']);
    expect(markdownResult.result.status).toBe('CALCULATED');
    expect(markdownResult.businessApproval).toBe('REQUIRED');
    expect(markdownResult.executionAuthority).toBe('NONE');
    expect(observedToolResults[5]).toMatch(/unknown|not found|tool/iu);
    expect(observedToolResults[6]).toMatch(/unknown|not found|tool/iu);
    expect(observedToolResults.join('\n')).not.toContain('FIXTURE_SECRET');

    const sessionDatabase = path.join(
      root,
      'data/db/durable-sessions',
      sessionId + '.sqlite',
    );
    const database = new DatabaseSync(sessionDatabase, { readOnly: true });
    try {
      const persistedEntries = database.prepare('SELECT * FROM entries').all();
      const persistedTrace = JSON.stringify(persistedEntries);
      expect(persistedTrace.includes('retailops_get_product')).toBe(true);
      expect(
        persistedTrace.includes('product-retailops-runtime-fixture') &&
          persistedTrace.includes('SIMULATED'),
      ).toBe(true);
      expect(persistedTrace).toContain('RETAILOPS_PRODUCT_TOOL_TRACE_COMPLETE');
      if (approvedHistory) expect(persistedTrace).toContain('ESTIMATED');
      expect(persistedTrace).not.toContain(
        'MEM0_PRIVATE_SENTINEL_must_not_enter_retailops_validation',
      );
    } finally {
      database.close();
    }
    const hostDatabase = new DatabaseSync(
      path.join(root, 'data/db/messages.db'),
      { readOnly: true },
    );
    try {
      expect(
        hostDatabase
          .prepare('SELECT COUNT(*) AS count FROM mem0_private_recall_snapshots')
          .get(),
      ).toEqual({ count: 0 });
      expect(
        hostDatabase
          .prepare('SELECT COUNT(*) AS count FROM mem0_private_capture_intents')
          .get(),
      ).toEqual({ count: 0 });
    } finally {
      hostDatabase.close();
    }
    expect(fs.existsSync(path.join(root, 'mem0-isolation-audit.jsonl'))).toBe(
      false,
    );
    expect(JSON.stringify(providerRequests)).not.toContain(
      'MEM0_PRIVATE_SENTINEL_must_not_enter_retailops_validation',
    );

    // A synthetic stranded capture proves startup/reconcile recovery does not
    // inspect or dispatch validation-session memory work.
    const recoveryProbe = new DatabaseSync(
      path.join(root, 'data/db/messages.db'),
    );
    let captureProbeId = '';
    try {
      const source = recoveryProbe
        .prepare(
          'SELECT i.id,i.payload_digest,r.owner_user_id,b.agent_profile_id AS profile_id ' +
            'FROM product_session_inputs i ' +
            'JOIN product_session_runtimes r ON r.session_id=i.session_id ' +
            'JOIN workspace_agent_profiles b ON b.group_folder=r.group_folder ' +
            'WHERE i.session_id=? AND i.state=\'completed\' ORDER BY i.created_at LIMIT 1',
        )
        .get(sessionId) as
        | {
            id: string;
            payload_digest: string;
            owner_user_id: string;
            profile_id: string;
          }
        | undefined;
      expect(source).toBeTruthy();
      captureProbeId = source!.id;
      recoveryProbe
        .prepare(
          'INSERT INTO mem0_private_capture_intents ' +
            '(input_id,owner_user_id,profile_id,scope_json,credential_version,' +
            'policy_version,payload_digest,state,ciphertext,attempts,created_at) ' +
            'VALUES(?,?,?,?,?,?,?,\'dispatching\',?,1,?)',
        )
        .run(
          source!.id,
          source!.owner_user_id,
          source!.profile_id,
          '{}',
          1,
          1,
          source!.payload_digest,
          'synthetic-recovery-probe-ciphertext',
          new Date().toISOString(),
        );
    } finally {
      recoveryProbe.close();
    }
    await stop();
    await start();
    await request(runtimeUrl);
    const recoveredDb = new DatabaseSync(
      path.join(root, 'data/db/messages.db'),
      { readOnly: true },
    );
    try {
      expect(
        recoveredDb
          .prepare(
            'SELECT state FROM mem0_private_capture_intents WHERE input_id=?',
          )
          .get(captureProbeId),
      ).toEqual({ state: 'dispatching' });
    } finally {
      recoveredDb.close();
    }
    expect(fs.existsSync(path.join(root, 'mem0-isolation-audit.jsonl'))).toBe(
      false,
    );

    const callsBeforeMissingStoreConfig = providerRequests.length;
    await stop();
    delete runtimeEnv.MINICLAW_RETAILOPS_READ_STORE_IDS;
    await start();
    const invalidGroups = (await request('/api/groups')).body.groups as Record<
      string,
      { folder: string }
    >;
    const invalidJid = Object.keys(invalidGroups).find((value) =>
      value.startsWith('web:'),
    )!;
    const invalidSession = await request(
      '/api/groups/' + encodeURIComponent(invalidJid) + '/sessions',
      'POST',
      {
        name: 'Missing store scope',
        requestId: randomUUID(),
        runtime: 'node-durable',
      },
    );
    expect(invalidSession.status).toBe(200);
    const invalidSessionId = invalidSession.body.session.id as string;
    const missingStoreRequestId = randomUUID();
    const missingStoreRun = await request('/api/messages', 'POST', {
      chatJid: invalidJid,
      agentId: invalidSessionId,
      requestId: missingStoreRequestId,
      content: 'This request must fail closed without a store allowlist.',
      followUpBehavior: 'queue',
    });
    if (missingStoreRun.status < 400) {
      const runtimeUrl =
        '/api/groups/' +
        encodeURIComponent(invalidJid) +
        '/sessions/' +
        invalidSessionId +
        '/runtime';
      let failedInput: Record<string, unknown> | undefined;
      await waitFor(async () => {
        const runtime = await request(runtimeUrl);
        failedInput = (runtime.body.inputs as Record<string, unknown>[]).find(
          (input) => input.request_id === missingStoreRequestId,
        );
        return failedInput?.state === 'failed';
      });
      expect(failedInput?.state).toBe('failed');
    } else {
      expect(missingStoreRun.status).toBeGreaterThanOrEqual(400);
    }
    expect(providerRequests).toHaveLength(callsBeforeMissingStoreConfig);

    await stop();
    runtimeEnv.MINICLAW_RETAILOPS_READ_STORE_IDS = '7';
    const authDatabase = new DatabaseSync(
      path.join(root, 'data/db/messages.db'),
    );
    try {
      const changed = authDatabase
        .prepare("UPDATE users SET role = 'member' WHERE username = ?")
        .run('retailops_admin_fixture');
      expect(Number(changed.changes)).toBe(1);
    } finally {
      authDatabase.close();
    }
    await start();

    const localPiFallback = await request(
      '/api/groups/' + encodeURIComponent(jid) + '/sessions',
      'POST',
      {
        name: 'Validation mode must not downgrade',
        requestId: randomUUID(),
        runtime: 'local-pi',
      },
    );
    expect(localPiFallback.status).toBe(409);

    const nonAdminRequestId = randomUUID();
    const callsBeforeNonAdmin = providerRequests.length;
    const nonAdminRun = await request('/api/messages', 'POST', {
      chatJid: jid,
      agentId: sessionId,
      requestId: nonAdminRequestId,
      content:
        'This existing Durable request must fail closed for a non-admin owner.',
      followUpBehavior: 'queue',
    });
    if (nonAdminRun.status < 400) {
      let failedInput: Record<string, unknown> | undefined;
      await waitFor(async () => {
        const runtime = await request(runtimeUrl);
        failedInput = (
          runtime.body.inputs as Record<string, unknown>[] | undefined
        )?.find((input) => input.request_id === nonAdminRequestId);
        return failedInput?.state === 'failed';
      });
      expect(failedInput?.state).toBe('failed');
    } else {
      expect(nonAdminRun.status).toBeGreaterThanOrEqual(400);
    }
    expect(providerRequests).toHaveLength(callsBeforeNonAdmin);
  } finally {
    await stop();
    provider.closeAllConnections();
    await new Promise<void>((resolve) => provider.close(() => resolve()));
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
