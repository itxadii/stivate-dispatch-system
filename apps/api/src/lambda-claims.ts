import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import type { Claims, Ctx } from './core';

/**
 * Claims verified by the API Gateway HTTP API JWT authorizer.
 * Hono's Lambda adapter exposes the raw event as c.env.event.
 */
export const claimsFromLambda = (c: Ctx): Claims | null => {
  const event = (c.env as { event?: APIGatewayProxyEventV2WithJWTAuthorizer } | undefined)?.event;
  return (event?.requestContext?.authorizer?.jwt?.claims as Claims | undefined) ?? null;
};
