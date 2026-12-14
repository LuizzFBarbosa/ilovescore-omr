// Gera o leitor em public/omr/ (não versionado): página, scripts, worker do homr-web,
// worker do pdf.js e os arquivos do onnxruntime-web.
import { build } from 'esbuild'
import { cpSync, mkdirSync, readdirSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const out = join(here, '..', 'public', 'omr')
const nm = join(here, 'node_modules')

for (const f of existsSync(out) ? readdirSync(out) : []) if (f !== 'models') rmSync(join(out, f), { recursive: true, force: true })
mkdirSync(join(out, 'ort'), { recursive: true })

const common = { bundle: true, external: ['fs', 'path', 'crypto', 'node:*'], format: 'esm', minify: true, target: 'es2022', logLevel: 'warning', legalComments: 'linked' }
await build({ ...common, entryPoints: [join(here, 'src/reader.ts')], outfile: join(out, 'reader.js') })
await build({ ...common, entryPoints: [join(nm, 'homr-web/dist/worker.js')], outfile: join(out, 'homr-worker.js'), platform: 'browser',
  // o worker do onnxruntime carrega os .mjs/.wasm de wasmPaths em tempo de execução
  external: ['fs', 'path', 'crypto', 'node:*', '*.wasm'] })
cpSync(join(nm, 'pdfjs-dist/build/pdf.worker.min.mjs'), join(out, 'pdf.worker.mjs'))
for (const f of readdirSync(join(nm, 'onnxruntime-web/dist'))) {
  if (/^ort-wasm-simd-threaded(\.jsep)?\.(mjs|wasm)$/.test(f)) cpSync(join(nm, 'onnxruntime-web/dist', f), join(out, 'ort', f))
}
cpSync(join(here, 'LICENSE'), join(out, 'LICENSE.txt'))
cpSync(join(nm, 'homr-web/NOTICE'), join(out, 'NOTICE-homr-web.txt'))
writeFileSync(join(out, 'index.html'), `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><title>Leitor de partituras ILoveScore</title></head>
<body>
<!-- Leitor de partituras do ILoveScore: software livre sob AGPL-3.0.
     Código-fonte: ${process.env.OMR_SOURCE_URL ?? 'https://github.com/LuizzFBarbosa/ilovescore-omr'} · Licença: LICENSE.txt · homr-web: https://github.com/jymen/homr-web -->
<script type="module" src="./reader.js"></script>
</body></html>
`)
console.log('Leitor gerado em public/omr/')
