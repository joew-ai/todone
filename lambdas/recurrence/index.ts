import { randomUUID } from 'node:crypto';
import type { ScheduledEvent } from 'aws-lambda';
import { Capability } from '../../shared/authorizationCapabilities';
import { enforceCapability } from '../authorization/enforcement';
import type { HouseholdRepository } from '../households/model';
import { getHouseholdRepository } from '../households/runtime';
import { logRequest } from '../shared/logger';
import { emitRecurrenceMetrics } from '../shared/metrics';

const SERVICE_ROUTE = 'recurrence.daily';
const GENERATION_FAILED = 'RECURRENCE_GENERATION_FAILED';

export interface RecurrenceHandlerDependencies {
  repository?: HouseholdRepository;
  now?: () => Date;
}

/**
 * Scheduled service boundary. This principal is separate from user grants and may only
 * reconcile recurrence; it never reads an HTTP event or caller identity.
 */
export async function reconcileRecurrence(
  repository: HouseholdRepository,
  at = new Date(),
): Promise<{ generated: number; missed: number; failures: number }> {
  if (!enforceCapability({ kind: 'recurrence-service' }, Capability.recurrenceGenerate))
    throw new Error('Recurrence generation is not authorized.');
  return repository.todos.reconcileDailyRecurrence(at);
}

export async function handler(
  _event: Partial<ScheduledEvent> = {},
  dependencies: RecurrenceHandlerDependencies = {},
): Promise<{ generated: number; missed: number; failures: number }> {
  const requestId = randomUUID();
  const startedAtMs = performance.now();
  try {
    const repository = dependencies.repository ?? getHouseholdRepository();
    const result = await reconcileRecurrence(
      repository,
      (dependencies.now ?? (() => new Date()))(),
    );
    const failed = result.failures > 0;
    emitRecurrenceMetrics(result);
    logRequest({
      requestId,
      route: SERVICE_ROUTE,
      method: 'SCHEDULE',
      status: failed ? 500 : 200,
      latencyMs: performance.now() - startedAtMs,
      outcome: failed ? 'error' : 'success',
      ...(failed ? { errorCode: GENERATION_FAILED } : {}),
    });
    return result;
  } catch {
    emitRecurrenceMetrics({ generated: 0, missed: 0, failures: 1 });
    logRequest({
      requestId,
      route: SERVICE_ROUTE,
      method: 'SCHEDULE',
      status: 500,
      latencyMs: performance.now() - startedAtMs,
      outcome: 'error',
      errorCode: GENERATION_FAILED,
    });
    throw new Error('Recurrence generation failed.');
  }
}
