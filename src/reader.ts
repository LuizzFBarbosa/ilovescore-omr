// Leitor de partituras do ILoveScore (programa separado, AGPL-3.0).
// Roda numa página própria (/omr/index.html), carregada pelo site num iframe.
// Recebe um PDF ou imagem, desenha cada página com o pdf.js e lê as notas com o
// homr-web (reconhecimento óptico de música no navegador), devolvendo MusicXML.

import { createRecognizer, type Recognizer, type RecognizeResult } from 'homr-web'
import * as pdfjs from 'pdfjs-dist'
import { mergePages } from './merge'
import type { FromReader, PageResult, ToReader } from './protocol'

pdfjs.GlobalWorkerOptions.workerSrc = new URL('./pdf.worker.mjs', location.href).href

const params = new URLSearchParams(location.search)
const modelsUrl = new URL(params.get('models') || './models/', location.href).href
/** lado maior da página desenhada, em pixels (~250 dpi numa folha A4) */
const PAGE_SIDE = 2900

let recognizer: Promise<Recognizer> | null = null
const controllers = new Map<string, AbortController>()

function post(msg: FromReader) {
  window.parent.postMessage(msg, location.origin)
}

function getRecognizer(): Promise<Recognizer> {
  recognizer ??= createRecognizer({
    baseUrl: modelsUrl,
    wasmPaths: new URL('./ort/', location.href).href,
    createWorker: () => new Worker(new URL('./homr-worker.js', location.href), { type: 'module' }),
  }).catch((e) => {
    recognizer = null
    throw e
  })
  return recognizer
}

async function canvasToPng(canvas: HTMLCanvasElement | OffscreenCanvas): Promise<Blob> {
  if ('convertToBlob' in canvas) return canvas.convertToBlob({ type: 'image/png' })
  return new Promise((ok, fail) => canvas.toBlob((b) => (b ? ok(b) : fail(new Error('falha ao gerar a imagem'))), 'image/png'))
}

/** Cada página do PDF vira uma imagem PNG com fundo branco. */
async function* pdfPages(data: ArrayBuffer, maxPages: number, onPage: (n: number, total: number) => void) {
  const task = pdfjs.getDocument({ data })
  const doc = await task.promise
  const total = Math.min(doc.numPages, maxPages)
  try {
    for (let n = 1; n <= total; n++) {
      onPage(n, total)
      const page = await doc.getPage(n)
      const v1 = page.getViewport({ scale: 1 })
      const viewport = page.getViewport({ scale: PAGE_SIDE / Math.max(v1.width, v1.height) })
      const canvas = document.createElement('canvas')
      canvas.width = Math.round(viewport.width)
      canvas.height = Math.round(viewport.height)
      const ctx = canvas.getContext('2d')!
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      await page.render({ canvas, canvasContext: ctx, viewport }).promise
      yield { image: await canvasToPng(canvas), width: canvas.width, height: canvas.height, total, pdfPages: doc.numPages }
      page.cleanup()
    }
  } finally {
    await task.destroy()
  }
}

/** Foto ou imagem: achata a transparência sobre branco, como o homr espera. */
async function imagePage(file: Blob) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' })
  const scale = Math.min(1, PAGE_SIDE / Math.max(bmp.width, bmp.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bmp.width * scale)
  canvas.height = Math.round(bmp.height * scale)
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height)
  bmp.close()
  return { image: await canvasToPng(canvas), width: canvas.width, height: canvas.height }
}

const ERRORS: Record<string, string> = {
  not_music: 'não encontrei pautas ou notas nesta página',
  tablature_only: 'a página só tem tablatura, que o leitor não converte',
  engine_missing: 'não consegui baixar os modelos do leitor',
  bad_input: 'não consegui abrir a imagem',
  timeout: 'a leitura demorou demais',
  cancelled: 'leitura cancelada',
}

async function read(req: Extract<ToReader, { type: 'omr:read' }>) {
  const started = performance.now()
  const ac = new AbortController()
  controllers.set(req.id, ac)
  const pages: PageResult[] = []
  let backend: string | undefined
  try {
    const isPdf = req.file.type === 'application/pdf' || /\.pdf$/i.test(req.name)
    const r = await getRecognizer()
    backend = r.backend
    const readPage = async (img: { image: Blob; width: number; height: number }, page: number, total: number) => {
      const res: RecognizeResult = await r.recognizePage(img.image, {
        ocr: false,
        signal: ac.signal,
        onProgress: (p) => {
          if (p.stage === 'models') {
            post({ type: 'omr:progress', id: req.id, page, pages: total, stage: 'models', fraction: p.total ? p.done / p.total : 0, loadedMb: Math.round(p.done / 1e6), totalMb: Math.round(p.total / 1e6) })
          } else {
            post({ type: 'omr:progress', id: req.id, page, pages: total, stage: 'reading', fraction: p.total ? p.done / p.total : 0 })
          }
        },
      })
      if (res.ok) {
        pages.push({ page, ...img, ok: true, musicXml: res.musicXml, staves: res.staves.map((s) => ({ ...s })), noteColumns: res.noteColumns ? [...res.noteColumns] : undefined, crop: res.crop })
      } else {
        pages.push({ page, ...img, ok: false, error: ERRORS[res.error] ?? `falha na leitura (${res.error})` })
        if (res.error === 'cancelled' || res.error === 'timeout') throw new Error(ERRORS[res.error])
      }
    }
    if (isPdf) {
      const data = await req.file.arrayBuffer()
      for await (const img of pdfPages(data, req.maxPages ?? 8, (n, total) => post({ type: 'omr:progress', id: req.id, page: n, pages: total, stage: 'pdf', fraction: 0 }))) {
        await readPage(img, pages.length + 1, img.total)
      }
    } else {
      await readPage(await imagePage(req.file), 1, 1)
    }
    const good = pages.filter((p) => p.ok && p.musicXml)
    if (!good.length) throw new Error(pages[0]?.error ?? 'nenhuma página com partitura')
    post({ type: 'omr:result', id: req.id, ok: true, musicXml: mergePages(good.map((p) => p.musicXml!)), pages, backend, ms: performance.now() - started })
  } catch (e) {
    post({ type: 'omr:result', id: req.id, ok: false, error: e instanceof Error ? e.message : String(e), pages, backend, ms: performance.now() - started })
  } finally {
    controllers.delete(req.id)
  }
}

window.addEventListener('message', (ev: MessageEvent<ToReader>) => {
  // Só aceita pedidos do próprio site (mesma origem).
  if (ev.origin !== location.origin || ev.source !== window.parent) return
  const msg = ev.data
  if (msg?.type === 'omr:read') void read(msg)
  else if (msg?.type === 'omr:cancel') controllers.get(msg.id)?.abort()
})

post({ type: 'omr:ready' })
