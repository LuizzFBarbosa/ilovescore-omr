// Gera o leitor em public/omr/ (não versionado): página, scripts, worker do homr-web,
// worker do pdf.js e os arquivos do onnxruntime-web.
import { build } from 'esbuild'
import { cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const out = join(here, '..', 'public', 'omr')
const nm = join(here, 'node_modules')

for (const f of existsSync(out) ? readdirSync(out) : []) if (f !== 'models') rmSync(join(out, f), { recursive: true, force: true })
mkdirSync(join(out, 'ort'), { recursive: true })

// Ajustes no homr-web, aplicados ao gerar o leitor (a build falha se o trecho mudar):
// duas pautas ligadas pelas barras de compasso viram um sistema de piano (pauta dupla)
// mesmo quando a chave { não é reconhecida. Sem isso o homr lê cada pauta sozinha e
// perde a mão direita ou junta as duas mãos na pauta de cima.
const patches = [
  {
    file: 'homr-web/dist/geometry/braces.js',
    find: `    const pairs = selectGrandstaffs(staffs, braces);
    if (pairs.size === 0) {`,
    replace: `    const pairs = selectGrandstaffs(staffs, braces);
    if (pairs.size === 0 && staffs.length === 2) {
        pairs.add(0);
    }
    if (pairs.size === 0) {`,
  },
  // A regra "só vale a pauta de baixo se ela tiver clave no começo" passa a valer
  // para cada sistema, e não para a página toda: uma pauta solta no primeiro sistema
  // não apaga mais a mão esquerda dos outros sistemas.
  {
    file: 'homr-web/dist/transformer/remove-duplicated-symbols.js',
    find: `    let hasLowerClef = false;
    return chords.map((chord, i) => chord.map((symbol) => {
        if (hasLowerClef) {
            return symbol;
        }
        if (i < 5 &&`,
    replace: `    let hasLowerClef = false;
    let start = 0;
    return chords.map((chord, at) => chord.map((symbol) => {
        const i = at - start;
        if (symbol.rhythm === "newline") {
            hasLowerClef = false;
            start = at + 1;
            return symbol;
        }
        if (hasLowerClef) {
            return symbol;
        }
        if (i < 5 &&`,
  },
]
const patchHomr = {
  name: 'patch-homr',
  setup(b) {
    b.onLoad({ filter: /homr-web[\\/]dist[\\/].*\.js$/ }, (args) => {
      const mine = patches.filter((p) => args.path.replaceAll('\\', '/').endsWith(p.file))
      if (!mine.length) return undefined
      let src = readFileSync(args.path, 'utf8')
      for (const p of mine) {
        if (!src.includes(p.find)) throw new Error(`homr-web mudou: não achei o trecho a ajustar em ${p.file}`)
        src = src.replace(p.find, p.replace)
        p.used = true
      }
      return { contents: src, loader: 'js' }
    })
  },
}

const common = {
  bundle: true,
  plugins: [patchHomr],
  external: ['fs', 'path', 'crypto', 'node:*'],
  format: 'esm',
  minify: true,
  target: 'es2022',
  logLevel: 'warning',
  legalComments: 'linked',
}
await build({ ...common, entryPoints: [join(here, 'src/reader.ts')], outfile: join(out, 'reader.js') })
await build({
  ...common,
  entryPoints: [join(nm, 'homr-web/dist/worker.js')],
  outfile: join(out, 'homr-worker.js'),
  platform: 'browser',
  // o worker do onnxruntime carrega os .mjs/.wasm de wasmPaths em tempo de execução
  external: ['fs', 'path', 'crypto', 'node:*', '*.wasm'],
})
for (const p of patches) if (!p.used) throw new Error(`ajuste do homr-web não aplicado: ${p.file}`)
cpSync(join(nm, 'pdfjs-dist/build/pdf.worker.min.mjs'), join(out, 'pdf.worker.mjs'))
for (const f of readdirSync(join(nm, 'onnxruntime-web/dist'))) {
  if (/^ort-wasm-simd-threaded(\.jsep)?\.(mjs|wasm)$/.test(f)) cpSync(join(nm, 'onnxruntime-web/dist', f), join(out, 'ort', f))
}
cpSync(join(here, 'LICENSE'), join(out, 'LICENSE.txt'))
cpSync(join(nm, 'homr-web/NOTICE'), join(out, 'NOTICE-homr-web.txt'))
writeFileSync(
  join(out, 'index.html'),
  `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><title>Leitor de partituras ILoveScore</title></head>
<body>
<!-- Leitor de partituras do ILoveScore: software livre sob AGPL-3.0.
     Código-fonte: ${process.env.OMR_SOURCE_URL ?? 'https://github.com/LuizzFBarbosa/ilovescore-omr'} · Licença: LICENSE.txt · homr-web: https://github.com/jymen/homr-web -->
<script type="module" src="./reader.js"></script>
</body></html>
`,
)
console.log('Leitor gerado em public/omr/')
