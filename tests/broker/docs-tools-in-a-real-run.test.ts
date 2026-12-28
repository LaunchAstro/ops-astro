// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Own business, picked-up task, Docs grants, custody process and loopback replay provider; proves the five model tools through production command doors.
import { beforeAll, expect, it } from 'vitest';
import { noDatabase, s, useBrokerWorld, world } from './broker-world.ts';
import { bridge, command, grantDocs, replied, runDocs, workOf } from './docs-turn-world.ts';

import { agentRunner } from '../../apps/worker/agent-runner.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import { withinCeiling } from '../../packages/core-records/src/authority/delegation-keys.ts';

useBrokerWorld('docs_run');
beforeAll(async () => {
  if (!noDatabase) await grantDocs();
});
it.skipIf(noDatabase)(
  'a picked-up run creates, finds, reads and updates Docs through the real broker and command door',
  async () => {
    const work = await workOf();
    const [delegation] = await s.db.admin.execute<{ collections: string[] }>(
      'select collections from public.delegations where id = $1',
      [work.picked['delegationId']],
    );
    expect(delegation?.collections).toContain('docs');
    const { result, sent, pageId } = await runDocs(work);
    expect(result).toEqual({ outcome: 'success', endCode: 'COMPLETED' });
    expect(sent.filter(({ verb }) => verb.startsWith('docs.')).map(({ verb }) => verb)).toEqual([
      'docs.create_folder',
      'docs.create_page',
      'docs.tree',
      'docs.page',
      'docs.update_page',
    ]);
    const [page] = await s.db.admin.execute<{ version: number; body: string }>(
      'select version, body from public.docs_pages where business_id = $1 and id = $2',
      [s.business, pageId],
    );
    expect(page).toMatchObject({ version: 2, body: 'Revised RUN_DOCS_MARK' });
    const audits = await s.db.admin.execute<{ command: string; subject: string }>(
      "select command, subject_record_id as subject from public.audit_events where actor_id = $1 and outcome = 'applied' and command like 'docs.%' order by seq",
      [s.agentActorId],
    );
    expect(audits).toHaveLength(5);
    expect(audits.every(({ subject }) => subject === work.taskId)).toBe(true);
    expect(JSON.stringify(world.provider.seen)).toContain('RUN_DOCS_MARK');
    const refs = sent
      .filter(({ verb }) => verb === 'model.call')
      .flatMap(({ body }) =>
        (body as { parts: { ref: string }[] }).parts.filter(({ ref }) => ref === 'docs'),
      );
    expect(
      refs.every((ref) => Object.keys(ref).toSorted().join(',') === 'operationId,ref,toolCallId'),
    ).toBe(true);
    const sources = await s.db.admin.execute<{ answer_source: string }>(
      'select answer_source from public.model_calls where lease_id = $1 order by accepted_at',
      [work.picked['leaseId']],
    );
    expect(sources.slice(1).every(({ answer_source }) => answer_source === 'outside')).toBe(true);
  },
);

it.skipIf(noDatabase).each(['read', 'write', 'both'])(
  'pickup without business Docs %s keeps task authority and refuses Docs',
  async (missing) => {
    await s.db.admin.execute(
      "update public.grants set revoked_at = clock_timestamp() where business_id = $1 and collection = 'docs' and (action = $2 or $2 = 'both') and revoked_at is null",
      [s.business, missing],
    );
    const work = await workOf();
    const [delegation] = await s.db.admin.execute<{
      collections: string[];
      actions: string[];
      purpose_scope_id: string;
    }>('select collections,actions,purpose_scope_id from public.delegations where id = $1', [
      work.picked['delegationId'],
    ]);
    expect(delegation?.collections).not.toContain('docs');
    expect(delegation?.actions).toEqual(['read', 'comment', 'write']);
    expect(delegation?.purpose_scope_id).toBe(work.taskId);
    const refused = await command(work, 'docs.tree', {});
    expect(isCommandRefusal(refused) && refused.code).toBe('DELEGATION_EXCLUDES_OPERATION');
    expect(withinCeiling('docs', 'comment')).toBe(false);
    await grantDocs();
  },
);

it.skipIf(noDatabase)(
  'repeated Docs calls stop at the existing twelve-call broker limit',
  async () => {
    const work = await workOf();
    let turns = 0;
    const call = bridge(work, () => {
      turns += 1;
      world.provider.script([replied('', [{ id: `c${turns}`, name: 'docs.tree', args: {} }])]);
    });
    const result = await agentRunner({ operation: 'model.replay_turn' }).compute({
      phase: 'compute',
      taskId: work.taskId,
      attemptId: String(work.picked['attemptId']),
      lease: { leaseId: work.picked['leaseId'], fence: work.picked['fence'] },
      call,
    });
    expect(result).toEqual({ outcome: 'call_limit', endCode: 'CALL_LIMIT_REACHED' });
    expect(turns).toBe(12);
  },
);
