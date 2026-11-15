/** Lambda entry point for the HTTP API (API Gateway HTTP API, payload v2). */
import { handle } from 'hono/aws-lambda';
import { createApp } from './app';
import { getSecret, requireEnv } from './config';
import { openNeon } from './db/neon';
import { claimsFromLambda } from './lambda-claims';

const app = createApp({
  version: process.env.APP_VERSION,
  openDb: async () => openNeon(await getSecret(requireEnv('NEON_URL_PARAM')))(),
  getClaims: claimsFromLambda,
});

export const handler = handle(app);
