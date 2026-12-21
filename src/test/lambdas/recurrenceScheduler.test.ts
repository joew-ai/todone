import { afterEach, describe, expect, it, vi } from 'vitest';
import { InMemoryHouseholdRepository } from '../../../lambdas/households/repository';
import { handler } from '../../../lambdas/recurrence/index';

afterEach(() => vi.restoreAllMocks());

async function fixture() {
  let n = 0;
  const repository = new InMemoryHouseholdRepository(
    () => `id-${++n}`,
    () => new Date('2026-03-08T04:30:30.000Z'),
  );
  await repository.bootstrap({
    sub: 'parent',
    username: 'parent',
    idempotencyKey: 'home',
    name: 'Private Family',
    timezone: 'America/Chicago',
  });
  await repository.provisionChild({
    callerSub: 'parent',
    childSub: 'child',
    householdId: 'id-1',
    username: 'child',
    displayName: 'Private Child',
    color: 'LAKE',
    idempotencyKey: 'child',
  });
  await repository.todos.createTemplate({
    householdId: 'id-1',
    callerMemberId: 'id-2',
    callerSub: 'parent',
    idempotencyKey: 'routine',
    title: 'Private routine title',
    assigneeMemberId: 'id-3',
  });
  return repository;
}

describe('daily recurrence scheduler boundary', () => {
  it('runs without a user login and logs only privacy-safe job metrics', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const repository = await fixture();
    const result = await handler(
      {},
      { repository, now: () => new Date('2026-03-08T18:00:00.000Z') },
    );
    expect(result).toEqual({ generated: 1, missed: 0, failures: 0 });
    const lines = log.mock.calls.map(([line]) => String(line));
    expect(lines.some((line) => line.includes('"route":"recurrence.daily"'))).toBe(true);
    expect(lines.some((line) => line.includes('RoundsGenerated'))).toBe(true);
    expect(lines.join('\n')).not.toMatch(
      /Private Family|Private Child|Private routine title|parent|child|id-1|id-3/,
    );
  });

  it('returns a generic failure without leaking raw diagnostics or identifiers', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const repository = await fixture();
    vi.spyOn(repository.todos, 'reconcileRecurrence').mockRejectedValue(
      new Error('private-table-diagnostic'),
    );
    await expect(handler({}, { repository })).rejects.toThrow('Recurrence generation failed.');
    const output = log.mock.calls.map(([line]) => String(line)).join('\n');
    expect(output).toContain('RECURRENCE_GENERATION_FAILED');
    expect(output).not.toContain('private-table-diagnostic');
  });
});
