import type { ApiResult } from './apiResult';
import { CurrentMembershipApi } from '../../shared/membershipContract';
import { SessionOperationCancelledError } from '../session/sessionErrors';

export const HttpHeader = {
  accept: 'accept',
  authorization: 'authorization',
  contentType: 'content-type',
  idempotencyKey: 'idempotency-key',
} as const;
export const APPLICATION_JSON = 'application/json';
export const HttpMethod = { get: 'GET', post: 'POST', put: 'PUT', delete: 'DELETE' } as const;
const NO_STORE = 'no-store';

export interface AuthenticatedJsonResponse<T> {
  response: Response;
  body: T | null;
}

export interface ApiFieldErrorBody {
  field: string;
  code: string;
  message: string;
}
export interface ApiFailureEnvelope {
  current?: unknown;
  error?: { fieldErrors?: ApiFieldErrorBody[] };
}
export interface ClientFailure<TCurrent = never> {
  kind: 'error';
  message: string;
  recoverable: boolean;
  denied: boolean;
  conflict: boolean;
  current?: TCurrent;
  fieldErrors?: ApiFieldErrorBody[];
}
export function requestFailure<TCurrent = never>(
  status: number | undefined,
  body: ApiFailureEnvelope | null | undefined,
  options: {
    deniedMessage: string;
    failureMessage: string;
    isValidCurrent?: (value: unknown) => value is TCurrent;
  },
): ClientFailure<TCurrent> {
  const denied = status === 401 || status === 403 || status === 404;
  return {
    kind: 'error',
    message: denied ? options.deniedMessage : options.failureMessage,
    recoverable: !denied,
    denied,
    conflict: status === 409,
    ...(status === 409 && body?.current !== undefined && options.isValidCurrent?.(body.current)
      ? { current: body.current }
      : {}),
    fieldErrors: body?.error?.fieldErrors,
  };
}

export interface AuthenticatedRequestSession {
  credentials(forceRenewal?: boolean): Promise<string>;
  isCurrent(): boolean;
  signal: AbortSignal;
  onResponse?(response: { status: number; code: unknown; url: string }): Promise<void>;
}
export type CredentialSource = string | AuthenticatedRequestSession;

function combineSignals(
  sessionSignal: AbortSignal | undefined,
  requestSignal: AbortSignal | null | undefined,
): AbortSignal | undefined {
  if (!sessionSignal) return requestSignal ?? undefined;
  if (!requestSignal) return sessionSignal;
  if (sessionSignal.aborted || requestSignal.aborted) {
    const controller = new globalThis.AbortController();
    controller.abort();
    return controller.signal;
  }
  const anySignal = (
    AbortSignal as typeof AbortSignal & { any?: (signals: AbortSignal[]) => AbortSignal }
  ).any;
  if (anySignal) return anySignal.call(AbortSignal, [sessionSignal, requestSignal]);
  const controller = new globalThis.AbortController();
  const abort = () => controller.abort();
  sessionSignal.addEventListener('abort', abort, { once: true });
  requestSignal.addEventListener('abort', abort, { once: true });
  return controller.signal;
}

/** Applies the application's non-cacheable bearer-token JSON request contract. */
export async function fetchAuthenticatedJson<T>(
  url: string,
  idToken: CredentialSource,
  init: RequestInit,
  fetchImpl: typeof fetch = fetch,
): Promise<AuthenticatedJsonResponse<T>> {
  const session = typeof idToken === 'string' ? null : idToken;
  const requireCurrentGeneration = () => {
    if (session && (!session.isCurrent() || session.signal.aborted))
      throw new SessionOperationCancelledError();
  };
  async function send(forceRenewal: boolean): Promise<AuthenticatedJsonResponse<T>> {
    requireCurrentGeneration();
    const token = session ? await session.credentials(forceRenewal) : idToken;
    requireCurrentGeneration();
    const signal = combineSignals(session?.signal, init.signal);
    const response = await fetchImpl(url, {
      ...init,
      ...(signal ? { signal } : {}),
      headers: {
        [HttpHeader.accept]: APPLICATION_JSON,
        ...init.headers,
        [HttpHeader.authorization]: `Bearer ${token}`,
      },
      cache: NO_STORE,
    });
    const body = (await response.json().catch(() => null)) as T | null;
    requireCurrentGeneration();
    return { response, body };
  }
  function errorCode(body: T | null): unknown {
    if (!body || typeof body !== 'object' || !('error' in body)) return null;
    const error = body.error;
    return error && typeof error === 'object' && 'code' in error ? error.code : null;
  }
  let result = await send(false);
  // Only a safe read gets one renewal retry. A sent write retains its endpoint's
  // original idempotency/uncertain-result contract and is never replayed here.
  if (
    session &&
    result.response.status === 401 &&
    errorCode(result.body) !== CurrentMembershipApi.credentialsStale &&
    (init.method ?? HttpMethod.get) === HttpMethod.get
  )
    result = await send(true);
  if (session?.onResponse)
    await session.onResponse({ status: result.response.status, code: errorCode(result.body), url });
  requireCurrentGeneration();
  return result;
}

export interface HealthResponse {
  status: 'ok';
  timestamp: string;
}

/**
 * Typed boundary between the Vue shell and the local API simulator (and,
 * later, the deployed API). Callers never see raw fetch/Response objects;
 * they receive a discriminated result they can render as loading, success,
 * or a recoverable error.
 */
export async function fetchHealth(
  fetchImpl: typeof fetch = fetch,
): Promise<ApiResult<HealthResponse>> {
  try {
    const response = await fetchImpl('/api/v1/health', {
      method: HttpMethod.get,
      headers: { [HttpHeader.accept]: APPLICATION_JSON },
    });

    if (!response.ok) {
      return {
        kind: 'error',
        message: 'The service is temporarily unavailable. Please try again.',
        recoverable: true,
      };
    }

    const data = (await response.json()) as HealthResponse;
    return { kind: 'success', data };
  } catch {
    return {
      kind: 'error',
      message: 'Could not reach the server. Check your connection and try again.',
      recoverable: true,
    };
  }
}
