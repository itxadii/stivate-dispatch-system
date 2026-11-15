// Bundles each Lambda into dist/<name>/index.mjs. Terraform zips these folders.
// The AWS SDK v3 is provided by the Node.js 22 Lambda runtime, so it is left out of the bundle.
import { build } from 'esbuild';
import { rmSync } from 'node:fs';

const entries = { api: 'src/lambda.ts', jobs: 'src/jobs.ts' };

rmSync('dist', { recursive: true, force: true });

for (const [name, entry] of Object.entries(entries)) {
  await build({
    entryPoints: [entry],
    outfile: `dist/${name}/index.mjs`,
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    minify: true,
    sourcemap: 'linked',
    external: ['@aws-sdk/*'],
    // Some CommonJS deps call require(); give the ESM bundle a real one.
    banner: { js: "import { createRequire } from 'module'; const require = createRequire(import.meta.url);" },
    logLevel: 'info',
  });
}
