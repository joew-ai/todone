import type { CapabilityKey } from './authorizationCapabilities';
import { TodoApi, type TodoLabelOption } from './todoContract';

const templates = '/api/v1/recurrence-templates';
const templateRoute = `${templates}/{templateId}`;
const template = (templateId: string) => `${templates}/${encodeURIComponent(templateId)}`;

export const RecurrenceApi = {
  templates,
  templateRoute,
  template,
  createTemplate: templates,
  editTemplate: template,
  retireTemplate: template,
  missedCorrectionRoute: TodoApi.missedCorrectionRoute,
  missedCorrection: TodoApi.missedCorrect,
} as const;

export const RecurrenceTemplateStatus = {
  active: 'ACTIVE',
  retired: 'RETIRED',
} as const;

export const RecurrenceError = {
  title: 'INVALID_RECURRENCE_TITLE',
  assignee: 'INVALID_RECURRENCE_ASSIGNEE',
  label: 'INVALID_RECURRENCE_LABEL',
  version: 'INVALID_RECURRENCE_VERSION',
  conflict: 'RECURRENCE_TEMPLATE_CONFLICT',
  invalidRequest: 'INVALID_RECURRENCE_REQUEST',
  invalidKey: 'INVALID_RECURRENCE_IDEMPOTENCY_KEY',
  keyConflict: 'RECURRENCE_IDEMPOTENCY_CONFLICT',
  unavailable: 'RECURRENCE_TEMPLATE_UNAVAILABLE',
  templateLimit: 'RECURRENCE_TEMPLATE_LIMIT_REACHED',
  failure: 'RECURRENCE_FAILURE',
} as const;

export interface RecurrenceMessages {
  conflict: string;
  invalidRequest: string;
  invalidKey: string;
  keyConflict: string;
  unavailable: string;
  templateLimit: string;
  failure: string;
}

export const MAX_HOUSEHOLD_RECURRENCE_TEMPLATES = 100;

export interface CreateRecurrenceTemplateInput {
  title: string;
  assigneeMemberId: string;
  labelId?: string;
}

export type EditRecurrenceTemplateInput = Omit<CreateRecurrenceTemplateInput, 'labelId'> & {
  labelId?: string | null;
};

export interface RecurrenceTemplate {
  templateId: string;
  title: string;
  assigneeMemberId: string;
  labelId?: string;
  status: (typeof RecurrenceTemplateStatus)[keyof typeof RecurrenceTemplateStatus];
  version: number;
  /** Household-local first date on which this template may generate. */
  startsOn: string;
  retiredAt?: string;
  allowedActions: CapabilityKey[];
}

export interface RecurrenceTemplateList {
  templates: RecurrenceTemplate[];
  labels?: TodoLabelOption[];
}

export interface RecurrenceTemplateRecordLike extends CreateRecurrenceTemplateInput {
  templateId: string;
  status: (typeof RecurrenceTemplateStatus)[keyof typeof RecurrenceTemplateStatus];
  version: number;
  startsOn: string;
  retiredAt?: string;
}
