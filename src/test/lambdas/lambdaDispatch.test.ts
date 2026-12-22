import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { handler as profileHandler } from '../../../lambdas/households/profile';
import { handler as todosHandler } from '../../../lambdas/todos/handlers';
import { InMemoryHouseholdRepository } from '../../../lambdas/households/repository';

function event(
  method: 'GET' | 'PUT',
  path: string,
  routeKey: string,
  body?: unknown,
): APIGatewayProxyEventV2 {
  return {
    version: '2.0',
    routeKey,
    rawPath: path,
    rawQueryString: '',
    headers: {},
    body: body === undefined ? undefined : JSON.stringify(body),
    requestContext: {
      requestId: 'request-1',
      http: { method, path: '/', protocol: 'HTTP/1.1', sourceIp: '127.0.0.1', userAgent: 'test' },
      authorizer: {
        jwt: {
          claims: { token_use: 'id', sub: 'parent', 'cognito:username': 'parent', iat: '100' },
          scopes: [],
        },
      },
    },
    isBase64Encoded: false,
  } as unknown as APIGatewayProxyEventV2;
}

async function repository() {
  let nextId = 0;
  const repo = new InMemoryHouseholdRepository(() => `id-${++nextId}`);
  await repo.bootstrap({
    sub: 'parent',
    username: 'parent',
    idempotencyKey: 'bootstrap',
    name: 'Family',
    timezone: 'UTC',
  });
  await repo.saveProfile({
    householdId: 'id-1',
    memberId: 'id-2',
    displayName: 'Parent',
    color: 'PINE',
    version: 0,
  });
  return repo;
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

describe('Lambda entry-point dispatch', () => {
  it('dispatches profile GET and PUT to the matching handlers', async () => {
    const repo = await repository();
    const read = await profileHandler(
      event('GET', '/api/v1/profiles/me', 'GET /api/v1/profiles/me'),
      {
        repository: repo,
      },
    );
    expect(read.statusCode).toBe(200);
    expect(JSON.parse(read.body ?? '{}').profile).toMatchObject({
      displayName: 'Parent',
      version: 1,
    });

    const update = await profileHandler(
      event('PUT', '/api/v1/profiles/me', 'PUT /api/v1/profiles/me', {
        displayName: 'Updated',
        color: 'LAKE',
        version: 1,
      }),
      { repository: repo },
    );
    expect(update.statusCode).toBe(200);
    expect(JSON.parse(update.body ?? '{}').profile).toMatchObject({
      displayName: 'Updated',
      color: 'LAKE',
      version: 2,
    });
  });

  it('dispatches Todo routes by API Gateway route key', async () => {
    const repo = await repository();
    const response = await todosHandler(event('GET', '/api/v1/todos', 'GET /api/v1/todos'), {
      repository: repo,
    });
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body ?? '{}')).toMatchObject({ todos: [], labels: [] });
  });

  it('rejects an unknown route without invoking a handler', async () => {
    const response = await profileHandler(event('GET', '/api/v1/unknown', 'GET /api/v1/unknown'), {
      repository: await repository(),
    });
    expect(response.statusCode).toBe(404);
  });
});
