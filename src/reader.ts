// Leitor de partituras do ILoveScore (programa separado, AGPL-3.0).
// Roda numa página própria (/omr/index.html), carregada pelo site num iframe.
// Recebe um PDF ou imagem, desenha cada página com o pdf.js e lê as notas, devolvendo MusicXML.
// PDF feito em programa de partitura (LilyPond, MuseScore...): as notas são lidas dos próprios
// símbolos gravados no PDF (src/vector), uma a uma, com conferência de cada compasso.
// PDF escaneado ou foto: reconhecimento pela imagem com o homr-web.

import { createRecognizer, type Recognizer, type RecognizeResult } from 'homr-web'
import * as pdfjs from 'pdfjs-dist'
import { mergePages } from './merge'
import type { FromReader, PageResult, ToReader } from './protocol'
import { newVectorState, readVectorPage } from './vector'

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

/**
 * Só para a leitura: todo pixel que não é quase branco vira preto. O pdf.js desenha
 * as linhas finas da pauta em cinza claro, e com elas assim o homr deixa de ver
 * algumas pautas e junta as duas mãos numa só. A imagem mostrada continua a original.
 */
function darken(ctx: CanvasRenderingContext2D, width: number, height: number) {
  const img = ctx.getImageData(0, 0, width, height)
  const d = img.data
  for (let i = 0; i < d.length; i += 4) {
    const v = Math.min(d[i], d[i + 1], d[i + 2]) < 235 ? 0 : 255
    d[i] = d[i + 1] = d[i + 2] = v
  }
  ctx.putImageData(img, 0, 0)
}

/** Desenha a página com o lado maior em `side` pixels, sobre fundo branco. */
async function renderPage(page: pdfjs.PDFPageProxy, side: number) {
  const v1 = page.getViewport({ scale: 1 })
  const viewport = page.getViewport({ scale: side / Math.max(v1.width, v1.height) })
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(viewport.width)
  canvas.height = Math.round(viewport.height)
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  await page.render({ canvas, canvasContext: ctx, viewport }).promise
  return { canvas, ctx }
}

/** Só a imagem escurecida, para ler de novo a página em outro tamanho. */
async function readImageAt(page: pdfjs.PDFPageProxy, side: number) {
  const { canvas, ctx } = await renderPage(page, side)
  darken(ctx, canvas.width, canvas.height)
  return canvasToPng(canvas)
}

/** Cada página do PDF vira uma imagem PNG com fundo branco. */
async function* pdfPages(data: ArrayBuffer, maxPages: number, onPage: (n: number, total: number) => void) {
  // fontExtraProperties: o leitor vetorial precisa do arquivo de cada fonte para saber o nome dos símbolos
  const task = pdfjs.getDocument({ data, fontExtraProperties: true })
  const doc = await task.promise
  const total = Math.min(doc.numPages, maxPages)
  try {
    for (let n = 1; n <= total; n++) {
      onPage(n, total)
      const page = await doc.getPage(n)
      const { canvas, ctx } = await renderPage(page, PAGE_SIDE)
      const image = await canvasToPng(canvas)
      darken(ctx, canvas.width, canvas.height)
      const readImage = await canvasToPng(canvas)
      yield { page, image, readImage, reread: (side: number) => readImageAt(page, side), width: canvas.width, height: canvas.height, total, pdfPages: doc.numPages }
      page.cleanup()
    }
  } finally {
    await task.destroy()
  }
}

/** Páginas lidas por padrão (o leitor vetorial é rápido; o de imagem leva alguns segundos por página). */
const MAX_PAGES = 60

/** Tamanhos para ler de novo uma página de piano em que algum sistema ficou com uma pauta só. */
const RETRY_SIDES = [2600, 2400]

/** Quantos sistemas da página têm notas só na pauta de cima. */
function systemsWithOneHand(xml: string): number {
  return xml.split('new-system').filter((s) => s.includes('<note') && !s.includes('<staff>2</staff>')).length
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
    let piano = false
    type PageImage = { image: Blob; readImage?: Blob; reread?: (side: number) => Promise<Blob>; width: number; height: number }
    const readPage = async ({ readImage, reread, ...img }: PageImage, page: number, total: number) => {
      // os modelos (~190 MB) só são baixados quando alguma página precisa do reconhecimento pela imagem
      const r = await getRecognizer()
      backend = r.backend
      const recognize = (image: Blob) =>
        r.recognizePage(image, {
          ocr: false,
          signal: ac.signal,
          onProgress: (p) => {
            if (p.stage === 'models') {
              post({
                type: 'omr:progress',
                id: req.id,
                page,
                pages: total,
                stage: 'models',
                fraction: p.total ? p.done / p.total : 0,
                loadedMb: Math.round(p.done / 1e6),
                totalMb: Math.round(p.total / 1e6),
              })
            } else {
              post({ type: 'omr:progress', id: req.id, page, pages: total, stage: 'reading', fraction: p.total ? p.done / p.total : 0 })
            }
          },
        })
      let res: RecognizeResult = await recognize(readImage ?? img.image)
      if (res.ok) {
        piano ||= res.musicXml.includes('<staff>2</staff>')
        // O homr às vezes não acha uma das pautas de um sistema de piano e lê só a outra;
        // em outro tamanho de imagem ele costuma achar. Fica a leitura com menos falhas.
        let missing = piano && reread ? systemsWithOneHand(res.musicXml) : 0
        for (const side of RETRY_SIDES) {
          if (!missing || !reread) break
          const again = await recognize(await reread(side))
          if (!again.ok && (again.error === 'cancelled' || again.error === 'timeout')) throw new Error(ERRORS[again.error])
          const left = again.ok ? systemsWithOneHand(again.musicXml) : Infinity
          if (left < missing) {
            res = again
            missing = left
          }
        }
      }
      if (res.ok) {
        pages.push({
          page,
          ...img,
          ok: true,
          musicXml: res.musicXml,
          staves: res.staves.map((s) => ({ ...s })),
          noteColumns: res.noteColumns ? [...res.noteColumns] : undefined,
          crop: res.crop,
          engine: 'image',
        })
      } else {
        pages.push({ page, ...img, ok: false, error: ERRORS[res.error] ?? `falha na leitura (${res.error})` })
        if (res.error === 'cancelled' || res.error === 'timeout') throw new Error(ERRORS[res.error])
      }
    }
    if (isPdf) {
      const data = await req.file.arrayBuffer()
      const vector = newVectorState()
      for await (const img of pdfPages(data, req.maxPages ?? MAX_PAGES, (n, total) =>
        post({ type: 'omr:progress', id: req.id, page: n, pages: total, stage: 'pdf', fraction: 0 }),
      )) {
        const n = pages.length + 1
        post({ type: 'omr:progress', id: req.id, page: n, pages: img.total, stage: 'reading', fraction: 0 })
        // primeiro, os símbolos gravados no PDF; se a página não tiver (escaneada), a imagem
        let vec: Awaited<ReturnType<typeof readVectorPage>> = null
        try {
          vec = await readVectorPage(img.page, pdfjs.OPS, vector)
        } catch (e) {
          console.warn('leitura vetorial falhou na página', n, e)
        }
        if (ac.signal.aborted) throw new Error(ERRORS.cancelled)
        if (vec) {
          pages.push({
            page: n,
            image: img.image,
            width: img.width,
            height: img.height,
            ok: true,
            musicXml: vec.musicXml,
            staves: vec.staves,
            noteColumns: vec.noteColumns,
            crop: { x0: 0, y0: 0, x1: 1, y1: 1 },
            engine: 'vector',
            checks: { heads: vec.heads, notes: vec.notes, measures: vec.measures.map(({ system, position, ok, problem }) => ({ system, position, ok, problem })) },
          })
        } else await readPage(img, n, img.total)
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
