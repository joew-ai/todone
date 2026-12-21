import { messages } from '../i18n/messages';
import { serializeCapabilities, type CapabilityKey } from '../../shared/authorizationCapabilities';
import {
  RecurrenceApi,
  RecurrenceTemplateStatus,
  isValidDayOfMonth,
  isValidRecurrenceFrequency,
  isValidWeekday,
  type CreateRecurrenceTemplateInput,
  type EditRecurrenceTemplateInput,
  type RecurrenceTemplate,
  type RecurrenceTemplateList,
} from '../../shared/recurrenceContract';
import { RecurrenceFrequency } from '../../shared/todoContract';
import {
  isValidDueDate,
  isValidTodoLabelName,
  isValidTodoTitle,
  isTodoIdentifier,
  type TodoLabelOption,
} from '../../shared/todoContract';
import {
  APPLICATION_JSON,
  fetchAuthenticatedJson,
  HttpHeader,
  HttpMethod,
  requestFailure,
  type ApiFailureEnvelope,
  type ClientFailure,
  type CredentialSource,
} from './apiClient';

export type RecurrenceResult<T> = { kind: 'success'; data: T } | ClientFailure<RecurrenceTemplate>;
type ApiFailure = ApiFailureEnvelope;

function failure(status?: number, body?: ApiFailure | null): ClientFailure<RecurrenceTemplate> {
  return requestFailure(status, body, {
    deniedMessage: messages.routines.unavailable,
    failureMessage: messages.routines.failed,
    isValidCurrent: validTemplate,
  });
}
function validSchedule(template: Partial<RecurrenceTemplate>): boolean {
  const frequency = template.frequency ?? RecurrenceFrequency.daily;
  if (!isValidRecurrenceFrequency(frequency)) return false;
  if (frequency === RecurrenceFrequency.daily)
    return template.weekday === undefined && template.dayOfMonth === undefined;
  if (frequency === RecurrenceFrequency.weekly)
    return isValidWeekday(template.weekday) && template.dayOfMonth === undefined;
  return isValidDayOfMonth(template.dayOfMonth) && template.weekday === undefined;
}
function validTemplate(value: unknown): value is RecurrenceTemplate {
  if (!value || typeof value !== 'object') return false;
  const template = value as Partial<RecurrenceTemplate>;
  return (
    isTodoIdentifier(template.templateId) &&
    isValidTodoTitle(template.title) &&
    isTodoIdentifier(template.assigneeMemberId) &&
    (template.labelId === undefined || isTodoIdentifier(template.labelId)) &&
    validSchedule(template) &&
    (template.status === RecurrenceTemplateStatus.active ||
      template.status === RecurrenceTemplateStatus.retired) &&
    Number.isSafeInteger(template.version) &&
    (template.version ?? 0) >= 1 &&
    isValidDueDate(template.startsOn) &&
    Array.isArray(template.allowedActions)
  );
}
function normalizeTemplate(template: unknown): RecurrenceTemplate | null {
  if (!validTemplate(template)) return null;
  const frequency = template.frequency ?? RecurrenceFrequency.daily;
  return {
    ...template,
    frequency,
    allowedActions: serializeCapabilities(template.allowedActions ?? []) as CapabilityKey[],
  };
}
function scheduleFields(
  input: Pick<CreateRecurrenceTemplateInput, 'frequency' | 'weekday' | 'dayOfMonth'>,
) {
  return {
    ...(input.frequency === undefined ? {} : { frequency: input.frequency }),
    ...(input.weekday === undefined ? {} : { weekday: input.weekday }),
    ...(input.dayOfMonth === undefined ? {} : { dayOfMonth: input.dayOfMonth }),
  };
}

export async function listRecurrenceTemplates(
  session: CredentialSource,
  send: typeof fetch = fetch,
): Promise<RecurrenceResult<{ templates: RecurrenceTemplate[]; labels: TodoLabelOption[] }>> {
  try {
    const { response, body } = await fetchAuthenticatedJson<RecurrenceTemplateList & ApiFailure>(
      RecurrenceApi.templates,
      session,
      { method: HttpMethod.get },
      send,
    );
    if (
      !response.ok ||
      !Array.isArray(body?.templates) ||
      !Array.isArray(body?.labels) ||
      body.labels.some(
        (label) => !isTodoIdentifier(label.labelId) || !isValidTodoLabelName(label.displayName),
      )
    )
      return failure(response.status, body);
    const templates: RecurrenceTemplate[] = [];
    for (const candidate of body.templates) {
      const template = normalizeTemplate(candidate);
      if (!template) return failure();
      templates.push(template);
    }
    return { kind: 'success', data: { templates, labels: body.labels } };
  } catch {
    return failure();
  }
}

export async function createRecurrenceTemplate(
  session: CredentialSource,
  input: CreateRecurrenceTemplateInput,
  idempotencyKey: string,
  send: typeof fetch = fetch,
): Promise<RecurrenceResult<RecurrenceTemplate>> {
  try {
    const { response, body } = await fetchAuthenticatedJson<
      ApiFailure & { template?: RecurrenceTemplate }
    >(
      RecurrenceApi.createTemplate,
      session,
      {
        method: HttpMethod.post,
        headers: {
          [HttpHeader.contentType]: APPLICATION_JSON,
          [HttpHeader.idempotencyKey]: idempotencyKey,
        },
        body: JSON.stringify({
          title: input.title.trim(),
          assigneeMemberId: input.assigneeMemberId,
          ...(input.labelId === undefined ? {} : { labelId: input.labelId }),
          ...scheduleFields(input),
        }),
      },
      send,
    );
    if (!response.ok || !body?.template) return failure(response.status, body);
    const template = normalizeTemplate(body.template);
    if (!template) return failure();
    return { kind: 'success', data: template };
  } catch {
    return failure();
  }
}

export async function editRecurrenceTemplate(
  session: CredentialSource,
  template: RecurrenceTemplate,
  input: EditRecurrenceTemplateInput,
  send: typeof fetch = fetch,
): Promise<RecurrenceResult<RecurrenceTemplate>> {
  try {
    const { response, body } = await fetchAuthenticatedJson<
      ApiFailure & { template?: RecurrenceTemplate }
    >(
      RecurrenceApi.editTemplate(template.templateId),
      session,
      {
        method: HttpMethod.put,
        headers: { [HttpHeader.contentType]: APPLICATION_JSON },
        body: JSON.stringify({
          version: template.version,
          title: input.title.trim(),
          assigneeMemberId: input.assigneeMemberId,
          ...(input.labelId === undefined ? {} : { labelId: input.labelId }),
          ...scheduleFields(input),
        }),
      },
      send,
    );
    if (!response.ok || !body?.template) return failure(response.status, body);
    const updated = normalizeTemplate(body.template);
    if (!updated || updated.version !== template.version + 1) return failure();
    return { kind: 'success', data: updated };
  } catch {
    return failure();
  }
}

export async function retireRecurrenceTemplate(
  session: CredentialSource,
  template: RecurrenceTemplate,
  send: typeof fetch = fetch,
): Promise<RecurrenceResult<RecurrenceTemplate>> {
  try {
    const { response, body } = await fetchAuthenticatedJson<
      ApiFailure & { template?: RecurrenceTemplate }
    >(
      RecurrenceApi.retireTemplate(template.templateId),
      session,
      {
        method: HttpMethod.delete,
        headers: { [HttpHeader.contentType]: APPLICATION_JSON },
        body: JSON.stringify({ version: template.version }),
      },
      send,
    );
    if (!response.ok || !body?.template) return failure(response.status, body);
    const updated = normalizeTemplate(body.template);
    if (
      !updated ||
      updated.version !== template.version + 1 ||
      updated.status !== RecurrenceTemplateStatus.retired
    )
      return failure();
    return { kind: 'success', data: updated };
  } catch {
    return failure();
  }
}
