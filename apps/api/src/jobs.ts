/**
 * Scheduled jobs Lambda, invoked by EventBridge Scheduler with { "job": "<name>" }.
 *
 * backup: exports every table as gzipped NDJSON to S3 (s3://<bucket>/backups/<date>/<table>.ndjson.gz).
 *         This is a second, independent copy alongside Neon's point-in-time restore.
 * Phase 2 adds: report-emails, rollups.
 */
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { sql } from 'drizzle-orm';
import { gzipSync } from 'node:zlib';
import { getSecret, requireEnv } from './config';
import { log } from './core';
import { openNeon } from './db/neon';

const s3 = new S3Client({});

const BACKUP_TABLES = [
  'warehouses',
  'users',
  'user_warehouses',
  'devices',
  'dispatches',
  'dispatch_items',
  'dc_counters',
  'dc_reservations',
  'pull_list_master',
  'lookup_values',
  'audit_logs',
] as const;

const PAGE = 5000;

const backup = async () => {
  const bucket = requireEnv('BACKUP_BUCKET');
  const { db, close } = await openNeon(await getSecret(requireEnv('NEON_URL_PARAM')))();
  const stamp = new Date().toISOString().slice(0, 10);
  const summary: Record<string, number> = {};
  try {
    for (const table of BACKUP_TABLES) {
      const lines: string[] = [];
      // Keyset-free paging by ctid order is fine for a nightly snapshot at this size.
      for (let offset = 0; ; offset += PAGE) {
        const r = await db.execute(sql`select row_to_json(t) as j from ${sql.identifier(table)} t limit ${PAGE} offset ${offset}`);
        const rows = (r as unknown as { rows: { j: unknown }[] }).rows;
        for (const row of rows) lines.push(JSON.stringify(row.j));
        if (rows.length < PAGE) break;
      }
      await s3.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: `backups/${stamp}/${table}.ndjson.gz`,
          Body: gzipSync(lines.join('\n')),
          ContentType: 'application/x-ndjson',
          ContentEncoding: 'gzip',
          ServerSideEncryption: 'AES256',
        }),
      );
      summary[table] = lines.length;
    }
  } finally {
    await close();
  }
  log('info', 'backup complete', { stamp, summary });
  return { stamp, summary };
};

const JOBS: Record<string, () => Promise<unknown>> = { backup };

export const handler = async (event: { job?: string }) => {
  const job = event?.job ?? '';
  const run = JOBS[job];
  if (!run) throw new Error(`Unknown job "${job}". Known jobs: ${Object.keys(JOBS).join(', ')}`);
  log('info', 'job start', { job });
  return run(); // throwing lets Scheduler retry and finally route to the dead-letter queue
};
