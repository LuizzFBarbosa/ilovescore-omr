// Tira de uma página de PDF os símbolos (glifos de fonte) e os traços (linhas, retângulos, curvas),
// já na posição da página, em pontos, com y crescendo para baixo.

import type { PDFPageProxy } from 'pdfjs-dist'
import { glyphNames } from './fontNames'

export interface Glyph {
  /** nome do símbolo na fonte (ex.: "noteheads.s2") ou, para letras e números, o próprio texto */
  name: string
  font: string
  /** tamanho da fonte na página (pontos) */
  size: number
  x: number
  y: number
  /** avanço do glifo (pontos) */
  w: number
}

export interface Shape {
  /** caixa do traço na página */
  x0: number
  y0: number
  x1: number
  y1: number
  filled: boolean
  curved: boolean
  /** pontos do contorno (sem os de controle das curvas) */
  pts: [number, number][]
  /** espessura do traço, quando é uma linha */
  lw: number
}

export interface PageVectors {
  width: number
  height: number
  glyphs: Glyph[]
  shapes: Shape[]
}

type M = [number, number, number, number, number, number]
const mul = (a: M, b: M): M => [
  a[0] * b[0] + a[1] * b[2],
  a[0] * b[1] + a[1] * b[3],
  a[2] * b[0] + a[3] * b[2],
  a[2] * b[1] + a[3] * b[3],
  a[4] * b[0] + a[5] * b[2] + b[4],
  a[4] * b[1] + a[5] * b[3] + b[5],
]
const apply = (m: M, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]

/** OPS do pdf.js, recebidos de fora para este arquivo não depender da versão do pacote. */
export interface Ops {
  [k: string]: number
}

interface FontInfo {
  names: Map<number, string>
  name: string
  matrix: number[]
}

export async function extractPage(page: PDFPageProxy, OPS: Ops): Promise<PageVectors> {
  const view = page.view
  const height = view[3] - view[1]
  const width = view[2] - view[0]
  // de coordenadas do PDF para a página com y para baixo
  const base: M = [1, 0, 0, -1, -view[0], view[3]]
  const list = await page.getOperatorList()
  const fonts = new Map<string, FontInfo>()
  const font = (id: string): FontInfo => {
    let f = fonts.get(id)
    if (!f) {
      let obj: { data?: Uint8Array; name?: string; fontMatrix?: number[] } = {}
      try {
        obj = page.commonObjs.get(id) as typeof obj
      } catch {
        /* fonte ainda não carregada */
      }
      f = { names: obj?.data ? glyphNames(obj.data) : new Map(), name: (obj?.name ?? '').replace(/^[A-Z]{6}\+/, ''), matrix: obj?.fontMatrix ?? [0.001, 0, 0, 0.001, 0, 0] }
      fonts.set(id, f)
    }
    return f
  }

  const glyphs: Glyph[] = []
  const shapes: Shape[] = []
  const seen = new Map<string, number>()
  let ctm: M = [1, 0, 0, 1, 0, 0]
  let lineWidth = 1
  const stack: { ctm: M; lineWidth: number }[] = []
  // estado de texto
  let tm: M = [1, 0, 0, 1, 0, 0]
  let tlm: M = [1, 0, 0, 1, 0, 0]
  let fontId = ''
  let fontSize = 1
  let charSpacing = 0
  let wordSpacing = 0
  let hScale = 1
  let leading = 0
  let rise = 0

  const lineScale = () => Math.sqrt(Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2]))

  const showText = (items: unknown[]) => {
    const f = font(fontId)
    const fm = f.matrix[0] || 0.001
    for (const it of items) {
      if (typeof it === 'number') {
        tm = mul([1, 0, 0, 1, (-it / 1000) * fontSize * hScale, 0], tm)
        continue
      }
      const g = it as { fontChar?: string; unicode?: string; width?: number; isSpace?: boolean } | null
      if (!g) continue
      const full = mul(mul([fontSize * hScale, 0, 0, fontSize, 0, rise], tm), mul(ctm, base))
      const [x, y] = apply(full, 0, 0)
      const scale = Math.hypot(full[2], full[3])
      const code = g.fontChar ? g.fontChar.codePointAt(0)! : -1
      const name = f.names.get(code) ?? g.unicode ?? ''
      const adv = (g.width ?? 0) * fm * fontSize
      if (name.trim()) glyphs.push({ name, font: f.name, size: scale, x, y, w: adv * Math.hypot(full[0], full[1]) / fontSize / hScale })
      tm = mul([1, 0, 0, 1, (adv + charSpacing + (g.isSpace ? wordSpacing : 0)) * hScale, 0], tm)
    }
  }

  const PAINT_FILL = new Set([OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke])
  const PAINT_STROKE = new Set([OPS.stroke, OPS.closeStroke])

  const addPath = (paint: number, data: ArrayLike<number> | null | undefined) => {
    if (!data || !(PAINT_FILL.has(paint) || PAINT_STROKE.has(paint))) return
    const filled = PAINT_FILL.has(paint)
    const lw = filled ? 0 : lineWidth * lineScale()
    const m = mul(ctm, base)
    let pts: [number, number][] = []
    let curved = false
    const flush = () => {
      if (pts.length >= 2 || (pts.length === 1 && lw > 0)) {
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
        for (const [x, y] of pts) {
          x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y)
        }
        const h = lw / 2
        const s: Shape = { x0: x0 - h, y0: y0 - h, x1: x1 + h, y1: y1 + h, filled, curved, pts, lw }
        const key = pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ') + (curved ? 'c' : '')
        // o LilyPond pinta cada traço duas vezes (preenchido e contornado): fica um só
        const prev = seen.get(key)
        if (prev === undefined) {
          seen.set(key, shapes.length)
          shapes.push(s)
        } else if (filled && !shapes[prev].filled) shapes[prev] = s // fica a forma preenchida, sem a espessura do contorno
      }
      pts = []
      curved = false
    }
    for (let i = 0; i < data.length; ) {
      const op = data[i++]
      if (op === 0) {
        flush()
        pts.push(apply(m, data[i], data[i + 1]))
        i += 2
      } else if (op === 1) {
        pts.push(apply(m, data[i], data[i + 1]))
        i += 2
      } else if (op === 2) {
        curved = true
        pts.push(apply(m, data[i + 4], data[i + 5]))
        i += 6
      } else if (op === 3) {
        curved = true
        pts.push(apply(m, data[i + 2], data[i + 3]))
        i += 4
      } else if (op === 4) {
        // fecha o contorno: nada a guardar
      } else break
    }
    flush()
  }

  const { fnArray, argsArray } = list
  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i]
    const a = argsArray[i] as any
    switch (fn) {
      case OPS.save:
        stack.push({ ctm, lineWidth })
        break
      case OPS.restore: {
        const s = stack.pop()
        if (s) ({ ctm, lineWidth } = s)
        break
      }
      case OPS.transform:
        ctm = mul(a as M, ctm)
        break
      case OPS.setLineWidth:
        lineWidth = a[0]
        break
      case OPS.beginText:
        tm = [1, 0, 0, 1, 0, 0]
        tlm = [1, 0, 0, 1, 0, 0]
        break
      case OPS.setFont:
        fontId = a[0]
        fontSize = a[1]
        break
      case OPS.setTextMatrix: {
        const v = (Array.isArray(a[0]) || ArrayBuffer.isView(a[0]) ? a[0] : a) as M
        tm = tlm = [v[0], v[1], v[2], v[3], v[4], v[5]]
        break
      }
      case OPS.moveText:
        tm = tlm = mul([1, 0, 0, 1, a[0], a[1]], tlm)
        break
      case OPS.setLeadingMoveText:
        leading = -a[1]
        tm = tlm = mul([1, 0, 0, 1, a[0], a[1]], tlm)
        break
      case OPS.setLeading:
        leading = a[0]
        break
      case OPS.nextLine:
        tm = tlm = mul([1, 0, 0, 1, 0, -leading], tlm)
        break
      case OPS.setCharSpacing:
        charSpacing = a[0]
        break
      case OPS.setWordSpacing:
        wordSpacing = a[0]
        break
      case OPS.setHScale:
        hScale = a[0] / 100
        break
      case OPS.setTextRise:
        rise = a[0]
        break
      case OPS.showText:
      case OPS.showSpacedText:
        showText(a[0])
        break
      case OPS.nextLineShowText:
        tm = tlm = mul([1, 0, 0, 1, 0, -leading], tlm)
        showText(a[0])
        break
      case OPS.nextLineSetSpacingShowText:
        wordSpacing = a[0]
        charSpacing = a[1]
        tm = tlm = mul([1, 0, 0, 1, 0, -leading], tlm)
        showText(a[2])
        break
      case OPS.constructPath:
        addPath(a[0], a[1]?.[0])
        break
    }
  }
  return { width, height, glyphs, shapes }
}
