// Confere a leitura vetorial de um PDF sem abrir o site: quantas notas, quais compassos não fecham.
// Uso (na pasta omr/): node check-pdf.mjs partitura.pdf
import { build } from 'esbuild'
import { readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const file = process.argv[2]
if (!file) {
  console.error('uso: node check-pdf.mjs partitura.pdf')
  process.exit(1)
}
const out = join(here, 'node_modules', '.check-vector.mjs')
await build({ entryPoints: [join(here, 'src/vector/index.ts')], bundle: true, platform: 'node', format: 'esm', outfile: out, external: ['pdfjs-dist'], logLevel: 'warning' })
const { newVectorState, readVectorPage } = await import(pathToFileURL(out).href)
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
// disableFontFace: false para o Node também guardar o arquivo de cada fonte
const doc = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(file)), fontExtraProperties: true, disableFontFace: false }).promise
const state = newVectorState()
let heads = 0
let notes = 0
let measures = 0
const bad = []
for (let n = 1; n <= doc.numPages; n++) {
  const r = await readVectorPage(await doc.getPage(n), pdfjs.OPS, state)
  if (!r) {
    console.log(`página ${n}: sem símbolos de partitura (seria lida pela imagem)`)
    continue
  }
  heads += r.heads
  notes += r.notes
  measures += r.measures.length
  for (const m of r.measures) if (!m.ok) bad.push(`página ${n}, linha ${m.system}, compasso ${m.position}: ${m.problem}`)
}
rmSync(out, { force: true })
console.log(`${notes} de ${heads} cabeças de nota lidas; ${measures - bad.length} de ${measures} compassos fecham`)
for (const b of bad) console.log('  conferir:', b)
process.exit(bad.length || notes !== heads ? 2 : 0)
