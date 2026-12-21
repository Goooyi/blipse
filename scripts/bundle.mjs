// Pack the built Worker and web assets into deploy/bundle/ with a manifest (path, size, sha256).
// The no-token deploy path pulls this folder from GitHub by commit; see DEPLOY.md.
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'

const out = 'deploy/bundle'
rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })
cpSync('dist/worker/index.js', join(out, 'worker.js'))
cpSync('dist/web', join(out, 'web'), { recursive: true })
cpSync('testdata', join(out, 'testdata'), { recursive: true })

const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]))
const types = { jpg: 'image/jpeg', js: 'application/javascript', css: 'text/css', html: 'text/html', woff2: 'font/woff2', svg: 'image/svg+xml', png: 'image/png', json: 'application/json' }
const files = walk(out).map((p) => {
  const buf = readFileSync(p)
  const path = relative(out, p).split('\\').join('/')
  return { path, size: buf.length, sha256: createHash('sha256').update(buf).digest('hex'), type: types[path.split('.').pop()] ?? 'application/octet-stream' }
})
writeFileSync(join(out, 'manifest.json'), JSON.stringify({ built_at: new Date().toISOString(), files }, null, 2))
console.log(`bundle: ${files.length} files, ${(files.reduce((a, f) => a + f.size, 0) / 1024).toFixed(0)} KiB`)
