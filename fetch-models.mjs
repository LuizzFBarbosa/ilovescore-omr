// Baixa os modelos do leitor (homr 0.7.0) do release do homr-web no GitHub e confere o SHA-256
// de cada um com o manifesto do homr-web. Grava em <destino>/<sha256>/<arquivo>, o formato
// que o leitor espera. Uso: node fetch-models.mjs [destino=../public/omr/models]
// Para produção, envie a pasta gerada a um repositório de modelos do Hugging Face (gratuito,
// com CORS) e aponte NEXT_PUBLIC_OMR_MODELS_URL para .../resolve/main/
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { unzipSync } from 'fflate'

const here = dirname(fileURLToPath(import.meta.url))
const out = resolve(process.argv[2] ?? join(here, '..', 'public', 'omr', 'models'))
const HOMR = 'https://github.com/liebharc/homr/releases/download/onnx_checkpoints'
const HOMR_WEB = 'https://github.com/jymen/homr-web/releases/download/models-homr0.7.0'
const RAPIDOCR = 'https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.9.2/onnx'
// os mesmos três modelos de OCR vêm dentro do pacote Python rapidocr 3.9.2 (PyPI)
const RAPIDOCR_WHEEL = 'https://files.pythonhosted.org/packages/55/ed/0ee9b9281986974be9d2406ae0134c8d7c91d2fc613f16ffda9701eeda6f/rapidocr-3.9.2-py3-none-any.whl'

// De onde vem cada arquivo (as mesmas fontes que o homr-web usa)
function sources(file) {
  const wheel = { url: RAPIDOCR_WHEEL, zipped: true }
  if (file.startsWith('PP-OCRv6_det')) return [wheel, { url: `${RAPIDOCR}/PP-OCRv6/det/${file}` }]
  if (file.startsWith('PP-OCRv6_rec')) return [wheel, { url: `${RAPIDOCR}/PP-OCRv6/rec/${file}` }]
  if (file.startsWith('ch_ppocr')) return [wheel, { url: `${RAPIDOCR}/PP-OCRv4/cls/${file}` }]
  if (file.startsWith('tab-digits-')) return [{ url: `${HOMR_WEB}/${file}` }]
  return [{ url: `${HOMR}/${file.replace(/\.onnx$/, '.zip')}`, zipped: true }, { url: `${HOMR_WEB}/${file}` }]
}

const cache = new Map()
async function get(url) {
  if (!cache.has(url)) {
    cache.set(url, fetch(url).then(async (res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return new Uint8Array(await res.arrayBuffer())
    }))
  }
  return cache.get(url)
}

async function download(file) {
  const errors = []
  for (const { url, zipped } of sources(file)) {
    try {
      let bytes = await get(url)
      if (zipped) {
        const entry = Object.values(unzipSync(bytes, { filter: (f) => f.name.endsWith(file) }))[0]
        if (!entry) throw new Error('arquivo não está no zip')
        bytes = entry
      }
      return bytes
    } catch (e) {
      errors.push(`${url}: ${e.message}`)
    }
  }
  throw new Error(`não consegui baixar ${file}\n  ${errors.join('\n  ')}`)
}
// a versão do decoder para WebGPU não é usada pelo leitor
const SKIP = /_web_fp16\.onnx$/

const manifest = readFileSync(join(here, 'node_modules/homr-web/dist/models/manifest.js'), 'utf8')
const entries = [...manifest.matchAll(/sha256: "([0-9a-f]{64})",\s*urlPath: "([0-9a-f]{64})\/([^"]+)"/g)]
  .map(([, sha, , file]) => ({ sha, file }))
  .filter((e) => !SKIP.test(e.file))
if (!entries.length) throw new Error('manifesto do homr-web não encontrado')

let total = 0
const failed = []
for (const { sha, file } of entries) {
  const target = join(out, sha, file)
  if (existsSync(target) && createHash('sha256').update(readFileSync(target)).digest('hex') === sha) {
    total += readFileSync(target).length
    continue
  }
  process.stdout.write(`baixando ${file}… `)
  let bytes
  try {
    bytes = await download(file)
  } catch (e) {
    console.log('falhou')
    failed.push(e.message)
    continue
  }
  const got = createHash('sha256').update(bytes).digest('hex')
  if (got !== sha) throw new Error(`${file}: SHA-256 ${got}, esperado ${sha}`)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, bytes)
  total += bytes.length
  console.log(`${(bytes.length / 1e6).toFixed(1)} MB`)
}
console.log(`${entries.length - failed.length} de ${entries.length} modelos (${(total / 1e6).toFixed(0)} MB) em ${out}`)
if (failed.length) {
  console.error(failed.join('\n'))
  process.exitCode = 1
}
