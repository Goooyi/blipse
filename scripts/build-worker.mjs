// Bundle the Worker into one ES module (dist/worker/index.js).
import { build } from 'esbuild'
const r = await build({
  entryPoints: ['src/worker/index.ts'],
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  target: 'es2023',
  minify: true,
  sourcemap: false,
  outfile: 'dist/worker/index.js',
  mainFields: ['module', 'main'],
  conditions: ['workerd', 'worker', 'browser', 'import'],
  external: ['cloudflare:*', 'node:*'],
  metafile: true,
  logLevel: 'info',
})
const out = Object.entries(r.metafile.outputs)[0]
console.log('worker bundle', out[0], (out[1].bytes / 1024).toFixed(1), 'KiB')
