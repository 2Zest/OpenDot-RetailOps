import { randomUUID } from 'node:crypto';
import path from 'node:path';
import Database from 'better-sqlite3';
import { expect, test } from 'vitest';
import {
  botHandoffHttpFixture,
  waitFor,
} from './helpers/bot-handoff-http-fixture.js';

test('two independent Node Durable roles exchange frozen structured Handoff without widening grants (synthetic Provider)', async () => {
  const fixture = await botHandoffHttpFixture(undefined, {
    ADMIN_HOST_ONLY_MODE: 'false',
  });
  let database: Database.Database | undefined;
  try {
    fixture.setModel((_body, index) => ({
      text:
        index === 1
          ? 'R13_ANALYST_RESULT: fixture findings only'
          : 'R13_REVIEW_RESULT: independently checked supplied result',
    }));
    const base = await fixture.createGroup([], 3);
    const groupId = base.groupId;
    const analyst = {
      id: base.profileId,
      workspaceJid: base.workspaceJid,
      memberId: base.memberId,
      name: 'R13 Analyst',
    };
    const analystUpdate = await fixture.call(
      '/api/agent-profiles/' + analyst.id,
      'PATCH',
      {
        name: analyst.name,
        identity_prompt:
          'You are the analysis role R13 Analyst. Use only the frozen Handoff input and return a concise result.',
      },
    );
    expect(analystUpdate.status).toBe(200);
    let analystSnapshot = await fixture.snapshot(groupId);
    const analystMember = analystSnapshot.members.find(
      (row: any) => row.subject_id === analyst.id,
    );
    expect(analystMember).toBeTruthy();
    await fixture.json(
      await fixture.call(
        '/api/bot-groups/' +
          groupId +
          '/members/' +
          analystMember.id +
          '/runtime-grants',
        'POST',
        {
          runtime_kind: 'node-durable',
          max_model_attempts: 3,
          tool_capabilities: [],
          expected_revision: analystSnapshot.revision,
          expected_member_revision: analystMember.revision,
        },
      ),
    );

    const created = await fixture.json<any>(
      await fixture.call('/api/agent-profiles/quick-create', 'POST', {
        request_id: randomUUID(),
        name: 'R13 Independent Reviewer',
        avatar_shape: 'blob',
        avatar_color: '#1456f0',
        identity_prompt:
          'You are the independent review role R13 Independent Reviewer. Check only the frozen parent result and evidence references.',
      }),
    );
    const reviewerId = created.profile.id as string;
    const containerMode = await fixture.call(
      '/api/groups/' + encodeURIComponent(created.jid),
      'PATCH',
      { execution_mode: 'container' },
    );
    expect(containerMode.status).toBe(200);
    let snapshot = await fixture.snapshot(groupId);
    snapshot = (
      await fixture.json<any>(
        await fixture.call('/api/bot-groups/' + groupId + '/members', 'POST', {
          kind: 'bot',
          profile_id: reviewerId,
          scope_workspace_jid: created.jid,
          expected_revision: snapshot.revision,
        }),
      )
    ).snapshot;
    const reviewerMember = snapshot.members.find(
      (row: any) => row.subject_id === reviewerId,
    );
    expect(reviewerMember).toBeTruthy();
    await fixture.json(
      await fixture.call(
        '/api/bot-groups/' +
          groupId +
          '/members/' +
          reviewerMember.id +
          '/runtime-grants',
        'POST',
        {
          runtime_kind: 'node-durable',
          max_model_attempts: 3,
          tool_capabilities: [],
          expected_revision: snapshot.revision,
          expected_member_revision: reviewerMember.revision,
        },
      ),
    );
    const reviewer = {
      id: reviewerId,
      workspaceJid: created.jid as string,
      memberId: reviewerMember.id as string,
      name: 'R13 Independent Reviewer',
    };
    expect(analyst.id).not.toBe(reviewer.id);
    expect(analyst.workspaceJid).not.toBe(reviewer.workspaceJid);

    // A canary in another Group must not enter either role's native context.
    const other = await fixture.createGroup([], 1);
    const canary = 'R13_OTHER_GROUP_CANARY_' + randomUUID();
    await fixture.json(
      await fixture.call(
        '/api/bot-groups/' + other.groupId + '/messages',
        'POST',
        { content: canary, dispatch: false },
      ),
    );

    const frozenInput = {
      schema: 'retailops-handoff-input-v1',
      task: 'Summarize this synthetic fixture and preserve evidence references.',
      evidence: [{ id: 'fixture-evidence-01', digest: 'a'.repeat(64) }],
      constraints: ['read-only', 'do not infer missing facts'],
    };
    const accepted = await fixture.call(
      '/api/bot-groups/' + groupId + '/messages',
      'POST',
      { content: JSON.stringify(frozenInput), mentions: [analyst.id] },
    );
    expect(accepted.status, JSON.stringify(await accepted.clone().json())).toBe(
      202,
    );
    await accepted.body?.cancel();
    await waitFor(async () => {
      const snapshot = await fixture.snapshot(groupId);
      return snapshot.handoffs?.some(
        (row) => row.target_bot_id === analyst.id && row.state === 'completed',
      );
    });

    snapshot = await fixture.snapshot(groupId);
    const parent = snapshot.handoffs!.find(
      (row) => row.target_bot_id === analyst.id,
    )!;
    expect(parent).toMatchObject({
      state: 'completed',
      runtime_kind: 'node-durable',
      parent_handoff_id: null,
    });
    expect(parent.session_id).toBeTruthy();
    expect(parent.submission_id).toBeGreaterThan(0);
    expect(parent.task_id).toBeGreaterThan(0);
    expect(parent.payload_digest).toMatch(/^[a-f0-9]{64}$/u);

    const childInput = {
      schema: 'retailops-handoff-review-v1',
      task: 'Independently check only the analyst result against frozen evidence.',
      checks: ['evidence reference retained', 'no unsupported claims'],
      sourceDigest: parent.result_digest,
    };
    const delegation = {
      content: JSON.stringify(childInput),
      target_bot_ids: [reviewer.id],
      expected_revision: parent.revision,
    };
    const delegationKey = randomUUID();
    const delegated = await fixture.call(
      '/api/bot-groups/' + groupId + '/handoffs/' + parent.id + '/delegations',
      'POST',
      delegation,
      delegationKey,
    );
    expect(
      delegated.status,
      JSON.stringify(await delegated.clone().json()),
    ).toBe(202);
    const delegatedBody = (await delegated.json()) as {
      receipt: { message_id: string };
    };

    const replay = await fixture.call(
      '/api/bot-groups/' + groupId + '/handoffs/' + parent.id + '/delegations',
      'POST',
      delegation,
      delegationKey,
    );
    expect(replay.status).toBe(202);
    const replayBody = (await replay.json()) as {
      receipt: { message_id: string; replayed?: boolean };
    };
    expect(replayBody.receipt.message_id).toBe(
      delegatedBody.receipt.message_id,
    );
    expect(replayBody.receipt.replayed).toBe(true);

    await waitFor(async () => {
      snapshot = await fixture.snapshot(groupId);
      return snapshot.handoffs?.some(
        (row) =>
          row.parent_handoff_id === parent.id &&
          row.target_bot_id === reviewer.id &&
          row.state === 'completed',
      );
    });
    snapshot = await fixture.snapshot(groupId);
    const child = snapshot.handoffs!.find(
      (row) => row.parent_handoff_id === parent.id,
    )!;
    expect(child).toMatchObject({
      target_bot_id: reviewer.id,
      state: 'completed',
      runtime_kind: 'node-durable',
      depth: 1,
    });
    expect(child.session_id).not.toBe(parent.session_id);
    expect(child.submission_id).toBeGreaterThan(0);
    expect(child.task_id).toBeGreaterThan(0);
    expect(child.payload_digest).toMatch(/^[a-f0-9]{64}$/u);
    expect(fixture.requests).toHaveLength(2);
    expect(fixture.requests[0]!.tools ?? []).toEqual([]);
    expect(fixture.requests[1]!.tools ?? []).toEqual([]);
    expect(JSON.stringify(fixture.requests[0])).toContain('R13 Analyst');
    expect(JSON.stringify(fixture.requests[1])).toContain(
      'R13 Independent Reviewer',
    );
    expect(JSON.stringify(fixture.requests[1])).toContain('R13_ANALYST_RESULT');
    expect(JSON.stringify(fixture.requests)).not.toContain(canary);

    const replies = snapshot.messages.filter(
      (message) =>
        message.author_kind === 'bot' &&
        [analyst.id, reviewer.id].includes(message.author_id),
    );
    expect(
      replies.map((message) => [message.author_id, message.content]),
    ).toEqual([
      [analyst.id, 'R13_ANALYST_RESULT: fixture findings only'],
      [reviewer.id, 'R13_REVIEW_RESULT: independently checked supplied result'],
    ]);

    // The recipient kept its own empty grant; delegation added no tool authority.
    database = new Database(path.join(fixture.root, 'data/db/messages.db'), {
      readonly: true,
    });
    const reviewerWorkspace = database
      .prepare('SELECT execution_mode FROM registered_groups WHERE jid=?')
      .get(reviewer.workspaceJid) as { execution_mode: string } | undefined;
    expect(reviewerWorkspace?.execution_mode).toBe('container');
    const grants = database
      .prepare(
        'SELECT profile_id,workspace_jid,tool_capabilities FROM bot_group_runtime_grants WHERE member_id IN (?,?) AND revoked_at IS NULL ORDER BY profile_id',
      )
      .all(analyst.memberId, reviewer.memberId) as {
      profile_id: string;
      workspace_jid: string;
      tool_capabilities: string;
    }[];
    expect(grants).toHaveLength(2);
    expect(grants.map((row) => JSON.parse(row.tool_capabilities))).toEqual([
      [],
      [],
    ]);
    expect(new Set(grants.map((row) => row.workspace_jid)).size).toBe(2);

    const native = database
      .prepare(
        'SELECT id,parent_handoff_id,target_bot_id,payload,payload_digest,session_id,submission_id,task_id,result_digest FROM bot_group_handoffs WHERE id IN (?,?) ORDER BY depth',
      )
      .all(parent.id, child.id) as {
      id: string;
      parent_handoff_id: string | null;
      target_bot_id: string;
      payload: string;
      payload_digest: string;
      session_id: string | null;
      submission_id: number | null;
      task_id: number | null;
      result_digest: string | null;
    }[];
    expect(native).toHaveLength(2);
    expect(JSON.parse(native[0]!.payload).content).toBe(
      JSON.stringify(frozenInput),
    );
    expect(native[1]!.parent_handoff_id).toBe(parent.id);
    const childPayload = JSON.parse(native[1]!.payload);
    expect(childPayload.content).toBe(JSON.stringify(childInput));
    expect(childPayload.parent.result_digest).toBe(parent.result_digest);
    expect(childPayload.parent.untrusted_result).toBe(
      'R13_ANALYST_RESULT: fixture findings only',
    );
    expect(
      native.every((row) => row.session_id && row.submission_id && row.task_id),
    ).toBe(true);
    expect(
      native.every((row) => /^[a-f0-9]{64}$/u.test(row.payload_digest)),
    ).toBe(true);
    expect(
      native.every((row) => /^[a-f0-9]{64}$/u.test(row.result_digest ?? '')),
    ).toBe(true);

    // A non-member target is rejected without creating another Handoff or call.
    const denied = await fixture.call(
      '/api/bot-groups/' + groupId + '/handoffs/' + parent.id + '/delegations',
      'POST',
      {
        content: JSON.stringify({ schema: 'unauthorized-target' }),
        target_bot_ids: [randomUUID()],
        expected_revision: parent.revision,
      },
    );
    expect(denied.ok).toBe(false);
    snapshot = await fixture.snapshot(groupId);
    expect(snapshot.handoffs).toHaveLength(2);
    expect(fixture.requests).toHaveLength(2);
  } finally {
    database?.close();
    await fixture.dispose();
  }
}, 180000);
