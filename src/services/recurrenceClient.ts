import { messages } from '../i18n/messages';
import { serializeCapabilities, type CapabilityKey } from '../../shared/authorizationCapabilities';
import {
  RecurrenceApi,
  RecurrenceTemplateStatus,
  type CreateRecurrenceTemplateInput,
  type EditRecurrenceTemplateInput,
  type RecurrenceTemplate,
  type RecurrenceTemplateList,
} from '../../shared/recurrenceContract';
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
  type CredentialSource,
} from './apiClient';

type Failure = {
  kind: 'error';
  message: string;
  recoverable: boolean;
  denied: boolean;
  conflict: boolean;
  current?: RecurrenceTemplate;
  fieldErrors?: Array<{ field: string; code: string; message: string }>;
};
export type RecurrenceResult<T> = { kind: 'success'; data: T } | Failure;
type ApiFailure = {
  current?: RecurrenceTemplate;
  error?: { fieldErrors?: Failure['fieldErrors'] };
};

function failure(status?: number, body?: ApiFailure | null): Failure {
  const denied = status === 401 || status === 403 || status === 404;
  return {
    kind: 'error',
    message: denied ? messages.routines.unavailable : messages.routines.failed,
    recoverable: !denied,
    denied,
    conflict: status === 409,
    ...(status === 409 && body?.current && validTemplate(body.current)
      ? { current: body.current }
      : {}),
    fieldErrors: body?.error?.fieldErrors,
  };
}
function validTemplate(template: RecurrenceTemplate): template is RecurrenceTemplate {
  return (
    isTodoIdentifier(template?.templateId) &&
    isValidTodoTitle(template?.title) &&
    isTodoIdentifier(template?.assigneeMemberId) &&
    (template?.labelId === undefined || isTodoIdentifier(template.labelId)) &&
    (template?.status === RecurrenceTemplateStatus.active ||
      template?.status === RecurrenceTemplateStatus.retired) &&
    Number.isSafeInteger(template?.version) &&
    template.version >= 1 &&
    isValidDueDate(template?.startsOn) &&
    Array.isArray(template?.allowedActions)
  );
}
function normalizeTemplate(template: RecurrenceTemplate): RecurrenceTemplate | null {
  if (!validTemplate(template)) return null;
  return {
    ...template,
    allowedActions: serializeCapabilities(template.allowedActions ?? []) as CapabilityKey[],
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
