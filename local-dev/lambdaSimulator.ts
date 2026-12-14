import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';

type Handler = (event: APIGatewayProxyEventV2) => Promise<APIGatewayProxyStructuredResultV2>;

/**
 * Simulates API Gateway invoking a Lambda handler for local development and
 * integration tests. It builds a minimal APIGatewayProxyEventV2 from the
 * incoming Express request and writes the handler's response back through
 * Express, so handlers never depend on Express-specific types.
 */
export async function simulateLambda(handler: Handler, req: Request, res: Response): Promise<void> {
  let body: string | undefined;
  try {
    body = serializeRequestBody(req.body);
  } catch {
    res
      .status(400)
      .json({ error: { code: 'INVALID_JSON', message: 'The request body is invalid.' } });
    return;
  }
  const event: APIGatewayProxyEventV2 = {
    version: '2.0',
    routeKey: `${req.method} ${req.path}`,
    rawPath: req.path,
    rawQueryString: req.originalUrl.split('?').slice(1).join('?'),
    headers: req.headers as Record<string, string>,
    body,
    pathParameters: req.params,
    requestContext: {
      requestId: randomUUID(),
      http: {
        method: req.method,
        path: req.path,
        protocol: 'HTTP/1.1',
        sourceIp: req.ip ?? '',
        userAgent: req.headers['user-agent'] ?? '',
      },
    },
    isBase64Encoded: false,
    // Minimal shape; extended fields are added only when a handler needs them.
  } as unknown as APIGatewayProxyEventV2;

  try {
    const result = await handler(event);
    const headers = (result.headers ?? {}) as Record<string, string>;
    res.status(result.statusCode ?? 200);
    for (const [key, value] of Object.entries(headers)) {
      res.set(key, value);
    }
    res.send(result.body ?? '');
  } catch (error) {
    // The simulator never leaks handler internals; it mirrors what API
    // Gateway would do on an unhandled Lambda error.
    console.error('Unhandled simulator error', error instanceof Error ? error.message : error);
    res.status(500).json({ error: 'internal_error' });
  }
}

export function serializeRequestBody(body: unknown): string | undefined {
  return body === undefined ? undefined : JSON.stringify(body);
}
