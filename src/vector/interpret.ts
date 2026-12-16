// Lê a música de uma página de PDF vetorial (partitura gerada por programa: LilyPond, MuseScore...).
//
// Em vez de olhar a imagem, usa os próprios símbolos gravados no PDF: cada cabeça de nota, acidente,
// clave e pausa é um glifo de fonte com nome e posição exatos, e hastes, barras de colcheia e barras
// de compasso são retângulos. Assim nenhuma nota é "adivinhada": cada cabeça de nota do PDF vira uma
// nota, e cada compasso é conferido pela fórmula de compasso (a soma das durações de cada voz).

import type { Glyph, PageVectors, Shape } from './extract'
import { classify, isMusicFont, type Sym } from './symbols'

// ---------- tipos ----------

export interface Staff {
  index: number
  /** y das 5 linhas, de cima para baixo */
  lines: number[]
  top: number
  bottom: number
  sp: number
  x0: number
  x1: number
}

interface Item {
  g: Glyph
  sym: Sym
  x0: number
  x1: number
  y: number
  staff: Staff | null
}

export interface Head {
  item: Item
  type: 0 | 1 | 2 | -1
  grace: boolean
  stem: Stem | null
  /** acidente escrito antes da nota */
  acc: number | null
  /** posição na pauta: 0 = linha de baixo, 8 = linha de cima (meio espaço por unidade) */
  pos: number
  step: number
  octave: number
  alter: number
  tieStart: boolean
  tieStop: boolean
  finger?: number
  /** a mesma cabeça desenhada vale para duas vozes; esta é a cópia da segunda, e `of` a original */
  of?: Head
}

interface Stem {
  x: number
  y0: number
  y1: number
  heads: Head[]
  up: boolean
  beams: number
  flags: number
  group: number
}

interface Beam {
  xa: number
  xb: number
  ya: number
  yb: number
  stems: Stem[]
}

export interface Event {
  kind: 'chord' | 'rest'
  heads: Head[]
  rest?: Item
  stem: Stem | null
  staff: Staff
  x: number
  /** x da direita (cabeças), para os pontos de aumento */
  right: number
  /** duração escrita em semínimas, antes da quiáltera */
  base: number
  dots: number
  /** fração da quiáltera (2/3 numa tercina) */
  tuplet: [number, number] | null
  grace: boolean
  measureRest: boolean
  /** em semínimas, a partir do começo do compasso */
  onset: number
  voice: number
  /** a pausa ocupa o compasso inteiro (pausa de semibreve sozinha) */
  log: number
}

export interface Measure {
  x0: number
  x1: number
  events: Event[]
  /** voz → eventos (sem notas de enfeite) */
  voices: Map<number, Event[]>
  /** duração esperada (semínimas) */
  expected: number
  /** duração lida (semínimas) */
  length: number
  ok: boolean
  problem?: string
  implicit: boolean
  barRight: 'normal' | 'double' | 'final' | 'repeat-end' | 'repeat-both'
  repeatStart: boolean
  key?: number
  time?: [number, number]
  clefs: Map<number, ClefState>
  /** armadura vigente no compasso */
  fifths: number
  /** primeiro compasso de uma peça ou movimento */
  pieceStart: boolean
  /** as vozes fecham juntas, mas antes do fim (compasso incompleto) */
  short: boolean
}

export interface ClefState {
  sign: 'G' | 'F' | 'C'
  line: number
}

export interface SystemOut {
  staves: Staff[]
  measures: Measure[]
  y0: number
  y1: number
  x0: number
  x1: number
}

export interface PageMusic {
  systems: SystemOut[]
  /** cabeças de nota no PDF e quantas viraram nota na leitura */
  headCount: number
  noteCount: number
  sp: number
}

/** O que passa de uma página para a outra. */
export interface CarryState {
  time: [number, number] | null
  key: number
  /** notas com ligadura aberta no fim do último sistema, por pauta (índice na posição do sistema) */
  openTies: Map<number, Head[]>
  /** a próxima medida é início de peça (para aceitar anacruse) */
  pieceStart: boolean
}

export function newCarry(): CarryState {
  return { time: null, key: 0, openTies: new Map(), pieceStart: true }
}

// ---------- utilidades ----------

const EPS = 1e-4
const median = (a: number[]) => {
  if (!a.length) return 0
  const s = [...a].sort((x, y) => x - y)
  return s[Math.floor(s.length / 2)]
}

const STEPS = 'CDEFGAB'
/** Ordem dos sustenidos e bemóis na armadura (índice da nota, Dó = 0). */
const SHARP_ORDER = [3, 0, 4, 1, 5, 2, 6]
const FLAT_ORDER = [6, 2, 5, 1, 4, 0, 3]

function diatonicOf(clef: ClefState, pos: number): number {
  // número diatônico: Dó0 = 0; cada clave tem uma linha de referência
  const ref = clef.sign === 'G' ? 4 * 7 + 4 : clef.sign === 'F' ? 3 * 7 + 3 : 4 * 7
  const refPos = (clef.line - 1) * 2
  return ref + (pos - refPos)
}

function keyAlter(fifths: number, step: number): number {
  if (fifths > 0) return SHARP_ORDER.slice(0, fifths).includes(step) ? 1 : 0
  if (fifths < 0) return FLAT_ORDER.slice(0, -fifths).includes(step) ? -1 : 0
  return 0
}

// ---------- pautas ----------

interface HLine {
  y: number
  x0: number
  x1: number
  t: number
}

function findStaves(shapes: Shape[], pageWidth: number): Staff[] {
  const horiz: HLine[] = []
  for (const s of shapes) {
    const w = s.x1 - s.x0
    const h = s.y1 - s.y0
    if (s.curved || h > 2.5 || w < pageWidth * 0.08 || w < h * 20) continue
    horiz.push({ y: (s.y0 + s.y1) / 2, x0: s.x0, x1: s.x1, t: h })
  }
  // junta pedaços da mesma linha (alguns programas desenham a pauta compasso a compasso)
  horiz.sort((a, b) => a.y - b.y || a.x0 - b.x0)
  const lines: HLine[] = []
  for (const l of horiz) {
    const same = lines.find((o) => Math.abs(o.y - l.y) < 0.3 && l.x0 <= o.x1 + 3 && l.x1 >= o.x0 - 3)
    if (same) {
      same.x0 = Math.min(same.x0, l.x0)
      same.x1 = Math.max(same.x1, l.x1)
    } else lines.push({ ...l })
  }
  lines.sort((a, b) => a.y - b.y)
  const staves: Staff[] = []
  const used = new Set<number>()
  for (let i = 0; i < lines.length; i++) {
    if (used.has(i)) continue
    // procura 4 linhas seguintes com o mesmo espaçamento e a mesma extensão
    const a = lines[i]
    for (let j = i + 1; j < lines.length; j++) {
      if (used.has(j)) continue
      const b = lines[j]
      const sp = b.y - a.y
      if (sp < 2.5) continue
      if (sp > 15) break
      if (Math.abs(b.x0 - a.x0) > sp || Math.abs(b.x1 - a.x1) > sp) continue
      const five = [i, j]
      for (let k = 2; k < 5; k++) {
        const want = a.y + sp * k
        const idx = lines.findIndex((l, n) => !used.has(n) && Math.abs(l.y - want) < sp * 0.12 && Math.abs(l.x0 - a.x0) < sp && Math.abs(l.x1 - a.x1) < sp)
        if (idx < 0) break
        five.push(idx)
      }
      if (five.length === 5) {
        five.forEach((n) => used.add(n))
        const ys = five.map((n) => lines[n].y)
        staves.push({ index: 0, lines: ys, top: ys[0], bottom: ys[4], sp: (ys[4] - ys[0]) / 4, x0: a.x0, x1: a.x1 })
        break
      }
    }
  }
  staves.sort((a, b) => a.top - b.top)
  staves.forEach((s, i) => (s.index = i))
  return staves
}

// ---------- leitura da página ----------

export function readPage(v: PageVectors, carry: CarryState): PageMusic | null {
  const staves = findStaves(v.shapes, v.width)
  if (!staves.length) return null
  const sp = median(staves.map((s) => s.sp))

  // símbolos musicais
  const items: Item[] = []
  for (const g of v.glyphs) {
    const sym = classify(g.name, g.font)
    if (sym.kind === 'other') continue
    if (sym.kind === 'digit' && !sym.smufl && !isMusicFont(g.font) && !/ital/i.test(g.font)) continue
    items.push({ g, sym, x0: g.x, x1: g.x + g.w, y: g.y, staff: null })
  }
  const headItems = items.filter((i) => i.sym.kind === 'head')
  if (headItems.length + items.filter((i) => i.sym.kind === 'rest').length === 0) return null
  const normalSize = median(headItems.map((h) => h.g.size)) || sp * 4

  // sistemas: pautas ligadas por uma linha vertical (barra) ou por uma chave
  const verts = v.shapes.filter((s) => !s.curved && s.x1 - s.x0 <= sp * 0.8 && s.y1 - s.y0 >= sp * 0.9)
  const braces = items.filter((i) => i.sym.kind === 'brace')
  const linked = (a: Staff, b: Staff) =>
    verts.some((s) => s.y0 <= a.bottom + sp * 0.3 && s.y1 >= b.top - sp * 0.3 && s.y0 >= a.top - sp && s.y1 <= b.bottom + sp) ||
    braces.some((br) => br.x0 < a.x0 && br.y >= a.top && br.y <= b.bottom + sp)
  const systems: Staff[][] = []
  for (const s of staves) {
    const last = systems[systems.length - 1]
    if (last && linked(last[last.length - 1], s) && Math.abs(last[0].x0 - s.x0) < sp * 2) last.push(s)
    else systems.push([s])
  }

  // cada símbolo vai para a pauta mais próxima (dentro do sistema)
  const staffOf = (x: number, y: number): Staff | null => {
    let best: Staff | null = null
    let bd = Infinity
    for (const s of staves) {
      if (x < s.x0 - sp * 2 || x > s.x1 + sp) continue
      const d = y < s.top ? s.top - y : y > s.bottom ? y - s.bottom : 0
      if (d < bd) {
        bd = d
        best = s
      }
    }
    return best && bd < sp * 9 ? best : null
  }
  for (const it of items) it.staff = staffOf((it.x0 + it.x1) / 2, it.y)

  // ---------- hastes, barras de compasso e barras de colcheia ----------
  const heads: Head[] = headItems
    .filter((h) => h.staff)
    .map((item) => ({
      item,
      type: (item.sym as { type: 0 | 1 | 2 | -1 }).type,
      grace: item.g.size < normalSize * 0.85,
      stem: null,
      acc: null,
      pos: Math.round((item.staff!.bottom - item.y) / (item.staff!.sp / 2)),
      step: 0,
      octave: 4,
      alter: 0,
      tieStart: false,
      tieStop: false,
    }))

  const stems: Stem[] = []
  const nearHead = (s: Shape) => {
    const x = (s.x0 + s.x1) / 2
    return heads.some(
      (h) =>
        h.type > 0 &&
        h.item.y >= s.y0 - sp * 0.6 &&
        h.item.y <= s.y1 + sp * 0.6 &&
        (Math.abs(x - h.item.x1) < sp * 0.3 || Math.abs(x - h.item.x0) < sp * 0.3),
    )
  }
  // barras de compasso: cobrem a pauta inteira, de linha a linha, sem cabeça de nota na ponta
  const barShapes: Shape[] = []
  for (const s of verts) {
    const st = staves.find((p) => s.y0 <= p.top + p.sp * 0.25 && s.y1 >= p.bottom - p.sp * 0.25 && s.y0 >= p.top - p.sp * 0.6 && s.y1 <= p.bottom + p.sp * 0.6 && s.x0 >= p.x0 - 1 && s.x1 <= p.x1 + 1)
    const spans = systems.some((sys) => sys.length > 1 && s.y0 <= sys[0].bottom + sp * 0.3 && s.y1 >= sys[sys.length - 1].top - sp * 0.3)
    if ((st || spans) && !nearHead(s)) barShapes.push(s)
    else if (s.x1 - s.x0 <= sp * 0.3 && s.y1 - s.y0 >= sp * 1.0) stems.push({ x: (s.x0 + s.x1) / 2, y0: s.y0, y1: s.y1, heads: [], up: true, beams: 0, flags: 0, group: -1 })
  }

  // cabeça → haste: a haste fica na borda esquerda ou direita da cabeça e passa pela altura dela.
  // Primeiro decide a direção de cada haste (para que lado ela sai das cabeças).
  const candOf = new Map<Stem, Head[]>()
  for (const st of stems) {
    const c = heads.filter((h) => {
      if (h.type <= 0) return false
      if (h.item.y < st.y0 - sp * 0.4 || h.item.y > st.y1 + sp * 0.4) return false
      const tol = sp * (h.grace ? 0.25 : 0.3)
      return Math.abs(st.x - h.item.x1) < tol || Math.abs(st.x - h.item.x0) < tol
    })
    if (!c.length) continue
    const ys = c.map((h) => h.item.y)
    st.up = Math.min(...ys) - st.y0 > st.y1 - Math.max(...ys)
    // as cabeças ficam na ponta de baixo (haste para cima) ou na de cima (haste para baixo)
    const base = st.up ? st.y1 : st.y0
    const ok = c.filter((h) => (st.up ? h.item.y >= st.y0 + sp * 0.9 : h.item.y <= st.y1 - sp * 0.9) && Math.abs(h.item.y - base) < (st.y1 - st.y0))
    if (ok.length) candOf.set(st, ok)
  }
  const extra: Head[] = []
  for (const h of heads) {
    if (h.type <= 0) continue
    let up: Stem | null = null
    let down: Stem | null = null
    const dist = (st: Stem) => Math.min(Math.abs(st.x - h.item.x1), Math.abs(st.x - h.item.x0))
    for (const [st, c] of candOf) {
      if (!c.includes(h)) continue
      if (st.up) up = !up || dist(st) < dist(up) ? st : up
      else down = !down || dist(st) < dist(down) ? st : down
    }
    // a mesma nota desenhada duas vezes (uma por voz): a 2ª cópia fica com a haste para baixo
    const dup = up && down ? heads.find((o) => o !== h && o.stem === up && !o.of && Math.abs(o.item.x0 - h.item.x0) < sp * 0.1 && Math.abs(o.item.y - h.item.y) < sp * 0.1) : undefined
    const first = dup ? down : up ?? down
    if (!first) continue
    h.stem = first
    first.heads.push(h)
    if (dup) continue
    // cabeça compartilhada por duas vozes (haste para cima e para baixo na mesma nota)
    if (up && down && heads.some((o) => o !== h && Math.abs(o.item.x0 - h.item.x0) < sp * 0.1 && Math.abs(o.item.y - h.item.y) < sp * 0.1)) continue
    if (up && down) {
      const twin: Head = { ...h, stem: down, of: h }
      down.heads.push(twin)
      extra.push(twin)
    }
  }
  heads.push(...extra)
  const usedStems = stems.filter((s) => s.heads.length)

  // barras de colcheia: polígonos cheios de 4 pontos com dois lados verticais
  const beams: Beam[] = []
  for (const s of v.shapes) {
    if (!s.filled || s.curved || s.pts.length < 4 || s.pts.length > 5) continue
    const w = s.x1 - s.x0
    if (w < sp * 0.5) continue
    const pts = [...s.pts].sort((a, b) => a[0] - b[0])
    const [l1, l2, r1, r2] = pts
    if (Math.abs(l1[0] - l2[0]) > sp * 0.1 || Math.abs(r1[0] - r2[0]) > sp * 0.1) continue
    const tl = Math.abs(l1[1] - l2[1])
    const tr = Math.abs(r1[1] - r2[1])
    if (tl < sp * 0.25 || tl > sp * 0.8 || Math.abs(tl - tr) > sp * 0.1) continue
    beams.push({ xa: l1[0], xb: r1[0], ya: (l1[1] + l2[1]) / 2, yb: (r1[1] + r2[1]) / 2, stems: [] })
  }
  for (const b of beams) {
    for (const st of usedStems) {
      if (st.x < b.xa - sp * 0.2 || st.x > b.xb + sp * 0.2) continue
      const t = b.xb > b.xa ? (st.x - b.xa) / (b.xb - b.xa) : 0
      const y = b.ya + (b.yb - b.ya) * Math.min(1, Math.max(0, t))
      if (y >= st.y0 - sp * 0.4 && y <= st.y1 + sp * 0.4) {
        b.stems.push(st)
        st.beams++
      }
    }
  }
  // grupos de notas ligadas pela mesma barra
  let gid = 0
  const parent = new Map<Stem, Stem>()
  const find = (s: Stem): Stem => {
    let p = parent.get(s) ?? s
    while (p !== (parent.get(p) ?? p)) p = parent.get(p)!
    return p
  }
  for (const b of beams) for (let i = 1; i < b.stems.length; i++) parent.set(find(b.stems[i]), find(b.stems[0]))
  const groupIds = new Map<Stem, number>()
  for (const st of usedStems) {
    if (!st.beams) continue
    const r = find(st)
    if (!groupIds.has(r)) groupIds.set(r, gid++)
    st.group = groupIds.get(r)!
  }
  // colchetes (flags): na ponta de uma haste
  for (const f of items.filter((i) => i.sym.kind === 'flag')) {
    const fl = f.sym as { log: number }
    let best: Stem | null = null
    let bd = Infinity
    for (const st of usedStems) {
      const tip = st.up ? st.y0 : st.y1
      const d = Math.abs(st.x - f.x0) + Math.abs(tip - f.y) * 0.5
      if (Math.abs(st.x - f.x0) < sp * 0.4 && f.y >= st.y0 - sp && f.y <= st.y1 + sp && d < bd) {
        bd = d
        best = st
      }
    }
    if (best) best.flags = Math.max(best.flags, fl.log - 2)
  }

  // ---------- por sistema ----------
  const out: SystemOut[] = []
  // linhas de texto em negrito com uma palavra (ex.: "Allegretto"): título de andamento de uma peça
  const boldLines = new Map<number, number>()
  for (const g of v.glyphs) if (!isMusicFont(g.font) && /bold|black|heavy/i.test(g.font) && /[A-Za-z]/.test(g.name) && g.size >= normalSize * 0.4) boldLines.set(Math.round(g.y), (boldLines.get(Math.round(g.y)) ?? 0) + 1)
  const pieceTitleYs = [...boldLines.entries()].filter(([, n]) => n >= 4).map(([y]) => y)

  for (const sysStaves of systems) {
    const sys: SystemOut = {
      staves: sysStaves,
      measures: [],
      y0: sysStaves[0].top,
      y1: sysStaves[sysStaves.length - 1].bottom,
      x0: Math.min(...sysStaves.map((s) => s.x0)),
      x1: Math.max(...sysStaves.map((s) => s.x1)),
    }
    // título em negrito logo acima do sistema (ex.: "Allegretto") = começo de um movimento novo
    const prevBottom = out.length ? out[out.length - 1].y1 : 0
    if (pieceTitleYs.some((y) => y > prevBottom + sp * 2 && y < sys.y0 - sp)) carry.pieceStart = true
    out.push(sys)
    const inSys = (it: Item) => it.staff && sysStaves.includes(it.staff)
    const sysItems = items.filter(inSys)
    const sysHeads = heads.filter((h) => sysStaves.includes(h.item.staff!))

    // barras de compasso do sistema, agrupadas por x
    const bars: { x0: number; x1: number; thick: boolean; n: number }[] = []
    for (const b of barShapes) {
      if (b.y1 < sys.y0 - sp || b.y0 > sys.y1 + sp) continue
      if (b.x0 < sys.x0 - sp || b.x1 > sys.x1 + sp) continue
      const thick = b.x1 - b.x0 > sp * 0.3
      const same = bars.find((o) => b.x0 <= o.x1 + sp * 0.1 && b.x1 >= o.x0 - sp * 0.1)
      if (same) {
        same.x0 = Math.min(same.x0, b.x0)
        same.x1 = Math.max(same.x1, b.x1)
        same.thick ||= thick
        same.n++
      } else bars.push({ x0: b.x0, x1: b.x1, thick, n: 1 })
    }
    bars.sort((a, b) => a.x0 - b.x0)
    // barra dupla / final / repetição: linhas a menos de 1 espaço viram uma barra só
    type Bar = { x0: number; x1: number; kind: Measure['barRight']; repeatStart: boolean }
    const merged: Bar[] = []
    const dots = sysItems.filter((i) => i.sym.kind === 'dot')
    for (const b of bars) {
      const last = merged[merged.length - 1]
      if (last && b.x0 - last.x1 < sp * 1.1) {
        last.x1 = b.x1
        last.kind = b.thick || last.kind === 'final' ? 'final' : 'double'
        continue
      }
      merged.push({ x0: b.x0, x1: b.x1, kind: b.thick ? 'final' : 'normal', repeatStart: false })
    }
    // a linha vertical bem no começo da pauta (que liga as pautas do sistema) não é barra de compasso
    while (merged.length && merged[0].x1 < sys.x0 + sp * 0.8) merged.shift()
    const repeatDots = new Set<Item>()
    for (const b of merged) {
      const near = (d: Item) => d.y > sysStaves[0].top - sp && d.y < sys.y1 + sp
      const left = dots.filter((d) => near(d) && d.x1 <= b.x0 + sp * 0.1 && d.x1 > b.x0 - sp * 1.2)
      const right = dots.filter((d) => near(d) && d.x0 >= b.x1 - sp * 0.1 && d.x0 < b.x1 + sp * 1.2)
      // pontos de repetição: no 2º e 3º espaço da pauta, sem nota logo antes
      const isRep = (ds: Item[]) =>
        ds.length >= 2 &&
        ds.every((d) => {
          const st = d.staff!
          const p = (st.bottom - d.y) / (st.sp / 2)
          return Math.abs(p - 3) < 0.4 || Math.abs(p - 5) < 0.4
        })
      if (isRep(left)) {
        b.kind = isRep(right) ? 'repeat-both' : 'repeat-end'
        left.forEach((d) => repeatDots.add(d))
      }
      if (isRep(right)) {
        b.repeatStart = true
        right.forEach((d) => repeatDots.add(d))
      }
    }

    // ---------- claves, armaduras e fórmulas por pauta ----------
    const clefsOf = new Map<Staff, { x: number; clef: ClefState; item: Item }[]>()
    for (const st of sysStaves) {
      const cl = sysItems
        .filter((i) => i.staff === st && i.sym.kind === 'clef')
        .map((i) => {
          const s = i.sym as { sign: 'G' | 'F' | 'C' }
          const p = Math.round((st.bottom - i.y) / (st.sp / 2))
          return { x: i.x0, clef: { sign: s.sign, line: p / 2 + 1 }, item: i }
        })
        .sort((a, b) => a.x - b.x)
      clefsOf.set(st, cl)
    }
    const clefAt = (st: Staff, x: number, sysIdx: number): ClefState => {
      const cl = clefsOf.get(st)!
      let c: ClefState | null = null
      for (const k of cl) if (k.x <= x) c = k.clef
      return c ?? cl[0]?.clef ?? (sysIdx === 0 ? { sign: 'G', line: 2 } : { sign: 'F', line: 4 })
    }

    // armaduras: acidentes logo depois da clave (ou de uma barra), na ordem certa (Fá Dó Sol... / Si Mi Lá...)
    const accItems = sysItems.filter((i) => i.sym.kind === 'acc')
    const keyAccs = new Set<Item>()
    const keyChanges: { x: number; fifths: number }[] = []
    for (const st of sysStaves) {
      const si = sysStaves.indexOf(st)
      const accs = accItems.filter((a) => a.staff === st).sort((a, b) => a.x0 - b.x0)
      const anchors: { x: number; start: boolean }[] = []
      const firstClef = clefsOf.get(st)![0]
      if (firstClef) anchors.push({ x: firstClef.item.x1, start: true })
      else anchors.push({ x: st.x0, start: true })
      for (const b of merged) anchors.push({ x: b.x1, start: false })
      for (const c of clefsOf.get(st)!.slice(1)) anchors.push({ x: c.item.x1, start: false })
      for (const an of anchors) {
        const run: Item[] = []
        let at = an.x
        for (const a of accs) {
          if (a.x0 < at - sp * 0.2) continue
          if (a.x0 - at > (run.length ? sp * 0.9 : sp * 1.8)) break
          run.push(a)
          at = a.x1
        }
        if (!run.length) continue
        const clef = clefAt(st, run[0].x0, si)
        const steps = run.map((a) => ((diatonicOf(clef, Math.round((st.bottom - a.y) / (st.sp / 2))) % 7) + 7) % 7)
        const alters = run.map((a) => (a.sym as { alter: number }).alter)
        // naturais de cancelamento primeiro, depois os da armadura nova
        let k = 0
        while (k < run.length && alters[k] === 0) k++
        const rest = alters.slice(k)
        const restSteps = steps.slice(k)
        let fifths: number | null = null
        if (!rest.length && k > 0) fifths = 0
        else if (rest.every((a) => a === 1) && restSteps.every((s, n) => s === SHARP_ORDER[n])) fifths = rest.length
        else if (rest.every((a) => a === -1) && restSteps.every((s, n) => s === FLAT_ORDER[n])) fifths = -rest.length
        if (fifths === null) {
          // só a parte inicial que segue a ordem é armadura; o resto é acidente de nota
          let n = 0
          const want = rest[0] === 1 ? SHARP_ORDER : FLAT_ORDER
          while (n < rest.length && rest[n] === rest[0] && restSteps[n] === want[n] && Math.abs(rest[0]) === 1) n++
          // um acidente só, colado a uma nota da mesma altura, é da nota
          const firstHead = sysHeads.filter((h) => h.item.staff === st && h.item.x0 > run[0].x1).sort((a, b) => a.item.x0 - b.item.x0)[0]
          if (n === 1 && firstHead && Math.abs(firstHead.item.y - run[k].y) < sp * 0.3 && firstHead.item.x0 - run[k].x1 < sp * 1.2) n = 0
          if (n === 0 && k === 0) continue
          fifths = n ? rest[0] * n : 0
          run.splice(k + n)
        }
        // um acidente só depois de barra, colado à nota, também é da nota
        if (!an.start && run.length === 1) {
          const h = sysHeads.find((h) => h.item.staff === st && Math.abs(h.item.y - run[0].y) < sp * 0.3 && h.item.x0 > run[0].x1 && h.item.x0 - run[0].x1 < sp * 1.2)
          if (h) continue
        }
        run.forEach((a) => keyAccs.add(a))
        if (si === 0 || !keyChanges.some((c) => Math.abs(c.x - an.x) < sp)) keyChanges.push({ x: an.start ? -Infinity : an.x, fifths })
      }
    }
    keyChanges.sort((a, b) => a.x - b.x)

    // fórmulas de compasso: C, C cortado ou dois números empilhados
    const timeChanges: { x: number; time: [number, number]; item: Item[] }[] = []
    for (const st of sysStaves.slice(0, 1)) {
      for (const t of sysItems.filter((i) => i.staff === st && i.sym.kind === 'timesig')) {
        const s = t.sym as { beats: number; beatType: number }
        timeChanges.push({ x: t.x0, time: [s.beats, s.beatType], item: [t] })
      }
      const digits = sysItems.filter(
        (i) => i.staff === st && i.sym.kind === 'digit' && (i.sym as { smufl: boolean }).smufl !== undefined && isMusicFont(i.g.font) && i.g.size >= normalSize * 0.75,
      )
      const mid = (st.top + st.bottom) / 2
      const used = new Set<Item>()
      for (const d of digits.sort((a, b) => a.x0 - b.x0)) {
        if (used.has(d) || d.y > mid + st.sp * 0.2) continue
        const top = digits.filter((o) => !used.has(o) && o.y <= mid + st.sp * 0.2 && Math.abs(o.y - d.y) < st.sp * 0.5 && o.x0 >= d.x0 - 0.1 && o.x0 < d.x0 + st.sp * 2.5)
        const bottom = digits.filter((o) => !used.has(o) && o.y > mid && o.x0 > d.x0 - st.sp * 1.5 && o.x0 < d.x0 + st.sp * 2.5 && o.y < st.bottom + st.sp)
        if (!bottom.length) continue
        const num = Number(top.sort((a, b) => a.x0 - b.x0).map((o) => (o.sym as { value: number }).value).join(''))
        const den = Number(bottom.sort((a, b) => a.x0 - b.x0).map((o) => (o.sym as { value: number }).value).join(''))
        ;[...top, ...bottom].forEach((o) => used.add(o))
        if (num > 0 && [1, 2, 4, 8, 16, 32].includes(den)) timeChanges.push({ x: d.x0, time: [num, den], item: [...top, ...bottom] })
      }
    }
    timeChanges.sort((a, b) => a.x - b.x)

    // ---------- números de quiáltera e dedilhados ----------
    const tupletNums = sysItems.filter((i) => i.sym.kind === 'digit' && !isMusicFont(i.g.font) && /ital/i.test(i.g.font))
    const fingers = sysItems.filter((i) => i.sym.kind === 'digit' && isMusicFont(i.g.font) && i.g.size < normalSize * 0.75 && !timeChanges.some((t) => t.item.includes(i)))

    // ---------- eventos (acordes e pausas) ----------
    const events: Event[] = []
    const byStem = new Map<Stem, Head[]>()
    const loose: Head[] = []
    for (const h of sysHeads) {
      if (h.stem) {
        const l = byStem.get(h.stem) ?? []
        l.push(h)
        byStem.set(h.stem, l)
      } else loose.push(h)
    }
    const mkEvent = (hs: Head[], stem: Stem | null): Event => {
      const counts = new Map<Staff, number>()
      for (const h of hs) counts.set(h.item.staff!, (counts.get(h.item.staff!) ?? 0) + 1)
      const staff = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].index - b[0].index)[0][0]
      const type = Math.min(...hs.map((h) => h.type))
      const beams = stem ? stem.beams + stem.flags : 0
      // cabeça vazada numa haste com barra: é a mesma cabeça de duas vozes (mínima + colcheia); nesta haste vale a barra
      const log = type === -1 ? -1 : type === 2 || (type === 1 && beams > 0) ? 2 + beams : type
      // x de referência: cabeças do lado "normal" da haste
      let main = hs
      if (stem) {
        const side = hs.filter((h) => (stem.up ? Math.abs(h.item.x1 - stem.x) : Math.abs(h.item.x0 - stem.x)) < (stem.up ? Math.abs(h.item.x0 - stem.x) : Math.abs(h.item.x1 - stem.x)))
        if (side.length) main = side
      }
      return {
        kind: 'chord',
        heads: hs.sort((a, b) => b.item.y - a.item.y),
        stem,
        staff,
        x: Math.min(...main.map((h) => h.item.x0)),
        right: Math.max(...hs.map((h) => h.item.x1)),
        base: 4 / 2 ** log,
        dots: 0,
        tuplet: null,
        grace: hs.every((h) => h.grace),
        measureRest: false,
        onset: 0,
        voice: 0,
        log,
      }
    }
    for (const [stem, hs] of byStem) events.push(mkEvent(hs, stem))
    // semibreves (sem haste): juntas se estão na mesma coluna e na mesma pauta
    loose.sort((a, b) => a.item.x0 - b.item.x0)
    const looseGroups: Head[][] = []
    for (const h of loose) {
      const g = looseGroups.find((g) => g[0].item.staff === h.item.staff && g[0].type === h.type && Math.abs(g[0].item.x0 - h.item.x0) < sp * 1.4 && h.grace === g[0].grace)
      if (g) g.push(h)
      else looseGroups.push([h])
    }
    for (const g of looseGroups) events.push(mkEvent(g, null))
    for (const r of sysItems.filter((i) => i.sym.kind === 'rest')) {
      const log = (r.sym as { log: number }).log
      events.push({
        kind: 'rest',
        heads: [],
        rest: r,
        stem: null,
        staff: r.staff!,
        x: r.x0,
        right: r.x1,
        base: 4 / 2 ** log,
        dots: 0,
        tuplet: null,
        grace: r.g.size < normalSize * 0.85,
        measureRest: false,
        onset: 0,
        voice: 0,
        log,
      })
    }
    // pontos de aumento: à direita das cabeças (ou da pausa), na mesma altura ou meio espaço acima
    const freeDots = dots.filter((d) => !repeatDots.has(d))
    for (const e of events) {
      const ys = e.kind === 'rest' ? [e.rest!.y] : e.heads.map((h) => h.item.y)
      const mine = freeDots.filter(
        (d) =>
          d.staff === e.staff &&
          d.x0 > e.right + sp * 0.05 &&
          d.x0 < e.right + sp * (e.kind === 'rest' ? 1.6 : 1.4) &&
          ys.some((y) => d.y >= y - sp * 0.8 && d.y <= y + sp * (e.kind === 'rest' ? 0.8 : 0.3)),
      )
      if (!mine.length) continue
      // colunas de pontos (ponto duplo = duas colunas)
      const xs = mine.map((d) => d.x0).sort((a, b) => a - b)
      let cols = 1
      for (let i = 1; i < xs.length; i++) if (xs[i] - xs[i - 1] > sp * 0.3) cols++
      // a 2ª coluna só vale se estiver logo depois da 1ª
      if (cols > 1 && xs[xs.length - 1] - xs[0] > sp * 1.3) cols = 1
      e.dots = Math.min(cols, 3)
    }
    // não deixa o mesmo ponto valer para duas notas de vozes diferentes: fica com a mais próxima
    const dotOwner = new Map<Item, Event>()
    for (const e of events) {
      if (!e.dots) continue
      const ys = e.kind === 'rest' ? [e.rest!.y] : e.heads.map((h) => h.item.y)
      for (const d of freeDots) {
        if (d.staff !== e.staff || d.x0 <= e.right || d.x0 > e.right + sp * 1.6) continue
        if (!ys.some((y) => d.y >= y - sp * 0.8 && d.y <= y + sp * 0.8)) continue
        const prev = dotOwner.get(d)
        if (!prev || d.x0 - e.right < d.x0 - prev.right) dotOwner.set(d, e)
      }
    }
    for (const e of events) if (e.dots && ![...dotOwner.values()].includes(e)) e.dots = 0

    // ---------- acidentes das notas ----------
    for (const a of accItems) {
      if (keyAccs.has(a)) continue
      let best: Head | null = null
      let bd = Infinity
      for (const h of sysHeads) {
        if (h.item.staff !== a.staff || Math.abs(h.item.y - a.y) > sp * 0.3) continue
        const d = h.item.x0 - a.x1
        if (d < -sp * 0.3 || d > sp * 3.5) continue
        const score = d + (h.acc !== null ? sp * 10 : 0)
        if (score < bd) {
          bd = score
          best = h
        }
      }
      if (best && best.acc === null) best.acc = (a.sym as { alter: number }).alter
    }

    for (const h of sysHeads) {
      if (!h.of) continue
      h.acc ??= h.of.acc
      h.of.acc ??= h.acc
    }

    // ---------- dedilhados: número pequeno acima ou abaixo do acorde ----------
    for (const f of fingers) {
      const fx = (f.x0 + f.x1) / 2
      let best: Event | null = null
      let bd = Infinity
      for (const e of events) {
        if (e.kind !== 'chord' || e.staff !== f.staff) continue
        const cx = (e.x + e.right) / 2
        if (Math.abs(cx - fx) > sp * 1.2) continue
        const ys = e.heads.map((h) => h.item.y)
        const dy = Math.min(Math.abs(f.y - Math.min(...ys)), Math.abs(f.y - Math.max(...ys)))
        if (dy > sp * 5) continue
        if (dy + Math.abs(cx - fx) < bd) {
          bd = dy + Math.abs(cx - fx)
          best = e
        }
      }
      if (best) {
        const above = f.y < Math.min(...best.heads.map((h) => h.item.y))
        const h = above ? best.heads[best.heads.length - 1] : best.heads[0]
        if (h.finger === undefined) h.finger = (f.sym as { value: number }).value
      }
    }

    // ---------- compassos ----------
    const starts = [sys.x0, ...merged.map((b) => b.x1)]
    const ends = [...merged.map((b) => b.x0), sys.x1 + 1]
    // trecho sem notas (ex.: clave e armadura antes de uma barra de repetição no começo do
    // sistema) não é compasso: junta com o compasso seguinte
    let pending: number | null = null
    for (let mi = 0; mi < starts.length; mi++) {
      const x1 = ends[mi]
      if (x1 - starts[mi] < sp * 0.5) continue
      const evs = events.filter((e) => e.x >= starts[mi] - sp * 0.2 && e.x < x1)
      const bar = merged[mi]
      if (!evs.length) {
        pending ??= starts[mi]
        continue
      }
      const x0 = pending ?? starts[mi]
      pending = null
      const first = !sys.measures.length
      const tc = timeChanges.filter((t) => t.x >= x0 - sp * 3 && t.x < x1 && (first || t.x >= x0 - sp))
      if (tc.length) carry.time = tc[tc.length - 1].time
      const kc = keyChanges.filter((k) => (first ? k.x < x1 : k.x >= x0 - sp && k.x < x1))
      const key = kc.length ? kc[kc.length - 1].fifths : carry.key
      const keyChanged = key !== carry.key || (first && out.length === 1 && kc.length > 0)
      carry.key = key
      const time = carry.time ?? [4, 4]
      const m: Measure = {
        x0,
        x1,
        events: evs.sort((a, b) => a.x - b.x),
        voices: new Map(),
        expected: (time[0] * 4) / time[1],
        length: 0,
        ok: false,
        implicit: false,
        barRight: bar?.kind ?? 'normal',
        repeatStart: mi > 0 && !!merged[mi - 1]?.repeatStart,
        short: false,
        key: keyChanged || tc.length ? key : undefined,
        time: tc.length ? time : undefined,
        clefs: new Map(),
        fifths: key,
        pieceStart: false,
      }
      sysStaves.forEach((st, si) => m.clefs.set(si, clefAt(st, x0 + sp * 0.5, si)))
      sys.measures.push(m)
    }

    // ---------- alturas: clave + armadura + acidentes do compasso ----------
    for (const m of sys.measures) {
      for (const st of sysStaves) {
        const si = sysStaves.indexOf(st)
        const state = new Map<number, number>() // número diatônico → alteração
        const hs = m.events.flatMap((e) => e.heads).filter((h) => h.item.staff === st).sort((a, b) => a.item.x0 - b.item.x0)
        for (const h of hs) {
          const d = diatonicOf(clefAt(st, h.item.x0, si), h.pos)
          h.step = ((d % 7) + 7) % 7
          h.octave = Math.floor(d / 7)
          if (h.acc !== null) state.set(d, h.acc)
          h.alter = state.get(d) ?? keyAlter(m.fifths, h.step)
        }
      }
    }

    // ---------- ligaduras de valor ----------
    const curves = v.shapes.filter((s) => s.curved && s.y1 >= sys.y0 - sp * 6 && s.y0 <= sys.y1 + sp * 6)
    for (const c of curves) {
      const w = c.x1 - c.x0
      if (w < sp * 0.8 || c.y1 - c.y0 > sp * 2.5) continue
      const left = c.pts.reduce((a, p) => (p[0] < a[0] ? p : a))
      const right = c.pts.reduce((a, p) => (p[0] > a[0] ? p : a))
      if (Math.abs(left[1] - right[1]) > sp * 0.6) continue
      const cy = (left[1] + right[1]) / 2
      const near = (h: Head) => Math.abs(h.item.y - cy) < sp * 1.6
      const a = sysHeads
        .filter((h) => near(h) && !h.grace && h.item.x1 - sp * 0.9 <= left[0] && left[0] <= h.item.x1 + sp * 1.2)
        .sort((p, q) => Math.abs(p.item.y - cy) - Math.abs(q.item.y - cy))[0]
      const b = sysHeads
        .filter((h) => near(h) && !h.grace && h.item.x0 - sp * 1.2 <= right[0] && right[0] <= h.item.x0 + sp * 0.9 && (!a || (h.pos === a.pos && h.item.staff === a.item.staff && h.item.x0 > a.item.x1)))
        .sort((p, q) => Math.abs(p.item.y - cy) - Math.abs(q.item.y - cy))[0]
      if (a && b && a.pos === b.pos && a.item.staff === b.item.staff) {
        a.tieStart = true
        b.tieStop = true
      } else if (a && !b && right[0] > sys.x1 - sp * 2.5) {
        a.tieStart = true // continua no próximo sistema
      } else if (!a && b && left[0] < Math.min(...sysHeads.map((h) => h.item.x0)) + sp * 0.5 && left[0] < b.item.x0) {
        b.tieStop = true
      }
    }
    for (const h of sysHeads)
      if (h.of) {
        h.tieStart = h.of.tieStart = h.tieStart || h.of.tieStart
        h.tieStop = h.of.tieStop = h.tieStop || h.of.tieStop
      }
    // a nota ligada mantém a alteração da anterior
    for (const st of sysStaves) {
      const hs = sysHeads.filter((h) => h.item.staff === st).sort((a, b) => a.item.x0 - b.item.x0)
      for (const b of hs) {
        if (!b.tieStop) continue
        const a = [...hs].reverse().find((h) => h.item.x0 < b.item.x0 && h.tieStart && h.pos === b.pos)
        if (a && b.acc === null) b.alter = a.alter
        if (!a) {
          const open = carry.openTies.get(sysStaves.indexOf(st))?.find((h) => h.step === b.step && h.octave === b.octave)
          if (open && b.acc === null) b.alter = open.alter
          if (!open) b.tieStop = false
        }
      }
    }
    carry.openTies = new Map()
    sysStaves.forEach((st, si) => {
      const last = sys.measures[sys.measures.length - 1]
      if (!last) return
      carry.openTies.set(
        si,
        last.events.flatMap((e) => e.heads).filter((h) => h.item.staff === st && h.tieStart && !sysHeads.some((o) => o.tieStop && o.pos === h.pos && o.item.staff === st && o.item.x0 > h.item.x0)),
      )
    })

    // ---------- ritmo: vozes, quiálteras e conferência de cada compasso ----------
    for (const m of sys.measures) {
      m.pieceStart = carry.pieceStart
      timeMeasure(m, sysStaves, sp, tupletNums, carry)
      carry.pieceStart = false
    }
  }

  // compasso incompleto logo antes de um sinal de repetição (no sistema seguinte) também vale
  const all = out.flatMap((s) => s.measures)
  all.forEach((m, i) => {
    if (m.short && !m.ok && all[i + 1]?.repeatStart) {
      m.ok = true
      m.problem = undefined
      m.implicit = true
      m.length = Math.max(0, ...m.events.map((e) => e.onset + (e.grace ? 0 : dur(e))))
    }
  })
  const noteCount = out.reduce((n, s) => n + s.measures.reduce((k, m) => k + m.events.reduce((j, e) => j + e.heads.filter((h) => !h.of).length, 0), 0), 0)
  return { systems: out, headCount: headItems.length, noteCount, sp }
}

// ---------- ritmo ----------

const dur = (e: Event) => {
  if (e.grace) return 0
  let d = e.base * (2 - 1 / 2 ** e.dots)
  if (e.tuplet) d = (d * e.tuplet[1]) / e.tuplet[0]
  return d
}
const sum = (es: Event[]) => es.reduce((s, e) => s + dur(e), 0)

/** Direção da haste de um evento; num grupo de barra vale a direção da maioria do grupo. */
function dirOf(e: Event, evs: Event[]): boolean | undefined {
  if (!e.stem) return undefined
  if (e.stem.group < 0) return e.stem.up
  const g = evs.filter((o) => o.stem?.group === e.stem!.group)
  const up = g.filter((o) => o.stem!.up).length
  return up * 2 === g.length ? e.stem.up : up * 2 > g.length
}

/**
 * Maneiras de repartir os eventos de uma pauta em vozes, da mais simples para a mais detalhada.
 * Um grupo de barra nunca é separado.
 */
function partitions(evs: Event[], staffMid: number, sp: number): Event[][][] {
  const out: Event[][][] = [[evs]]
  const byRest = (e: Event, up: Event[], down: Event[]) => {
    const y = e.rest!.y
    return y < staffMid - sp * 0.6 ? up : y > staffMid + sp * 0.6 ? down : up.length <= down.length ? up : down
  }
  // 1) pela direção das hastes (semibreves e pausas pela altura)
  {
    const up: Event[] = []
    const down: Event[] = []
    for (const e of evs) {
      const d = dirOf(e, evs)
      if (d !== undefined) (d ? up : down).push(e)
      else if (e.kind === 'rest') byRest(e, up, down).push(e)
      else (e.heads[0].item.y < staffMid ? up : down).push(e)
    }
    out.push([up, down])
  }
  // 2) direção das hastes, com notas sem haste (semibreves) numa voz própria
  {
    const up: Event[] = []
    const down: Event[] = []
    const whole: Event[] = []
    for (const e of evs) {
      const d = dirOf(e, evs)
      if (d !== undefined) (d ? up : down).push(e)
      else if (e.kind === 'rest') byRest(e, up, down).push(e)
      else whole.push(e)
    }
    out.push([up, down, whole])
  }
  // 3) notas com barra (arpejos) numa voz; as outras pela direção da haste; sem haste à parte.
  //    Uma pausa logo antes de um grupo com barra vai junto com ele.
  {
    const beamed: Event[] = []
    const up: Event[] = []
    const down: Event[] = []
    const whole: Event[] = []
    const sorted = [...evs].sort((a, b) => a.x - b.x)
    sorted.forEach((e, i) => {
      if (e.stem && e.stem.group >= 0) beamed.push(e)
      else if (e.kind === 'rest') {
        const next = sorted.slice(i + 1).find((o) => o.x > e.x + sp * 0.3)
        if (next?.stem && next.stem.group >= 0) beamed.push(e)
        else byRest(e, up, down).push(e)
      } else if (!e.stem) whole.push(e)
      else (e.stem.up ? up : down).push(e)
    })
    out.push([beamed, up, down, whole])
  }
  return out.map((p) => p.filter((v) => v.length).map((v) => v.sort((a, b) => a.x - b.x)))
}

type V = { staff: number; events: Event[] }

/** Grupos de notas sob a mesma barra. */
function beamGroups(evs: Event[]): Event[][] {
  const groups = new Map<number, Event[]>()
  for (const e of evs) if (e.stem && e.stem.group >= 0) groups.set(e.stem.group, [...(groups.get(e.stem.group) ?? []), e])
  return [...groups.values()]
}

/** Maneiras de ler as quiálteras sem número escrito: nenhuma, tercinas ou sextinas nos grupos. */
const VARIANTS: ([number, number] | null)[] = [null, [3, 2], [6, 4]]

function applyVariant(evs: Event[], fixed: Map<Event, [number, number] | null>, ratio: [number, number] | null) {
  for (const e of evs) e.tuplet = fixed.get(e) ?? null
  if (!ratio) return
  const sorted = [...evs].sort((a, b) => a.x - b.x)
  for (const g of beamGroups(evs)) {
    if (g.some((e) => fixed.get(e))) continue
    const unit = Math.min(...g.map((e) => e.base))
    const units = (es: Event[]) => Math.round(sum(es) / unit)
    if (units(g) % ratio[0] === 0) {
      g.forEach((e) => (e.tuplet = ratio))
      continue
    }
    // pausa no começo ou no fim do grupo (ex.: tercina "pausa, nota, nota")
    const i0 = sorted.indexOf(g.reduce((a, e) => (e.x < a.x ? e : a)))
    const i1 = sorted.indexOf(g.reduce((a, e) => (e.x > a.x ? e : a)))
    for (const r of [sorted[i0 - 1], sorted[i1 + 1]]) {
      if (r?.kind !== 'rest' || r.tuplet || fixed.get(r)) continue
      const withRest = [...g, r]
      if (units(withRest) % ratio[0] === 0) {
        withRest.forEach((e) => (e.tuplet = ratio))
        break
      }
    }
  }
}

/** Quantas vezes a ordem no papel (x) contradiz a ordem no tempo, comparando com notas já conferidas. */
function orderViolations(evs: Event[], anchors: Event[], sp: number): number {
  let bad = 0
  for (const e of evs)
    for (const a of anchors) {
      // com folga: uma voz pode ser deslocada para o lado (cabeças que se chocariam)
      if (e.x < a.x - sp * 1.6 && e.onset > a.onset - EPS) bad++
      else if (e.x > a.x + sp * 1.6 && e.onset < a.onset + EPS) bad++
    }
  return bad
}

function relOnsets(evs: Event[]): number {
  let t = 0
  for (const e of evs) {
    e.onset = t
    t += dur(e)
  }
  return t
}

/**
 * Acha o tempo de cada evento: vozes que somam o compasso, vozes que continuam em outra pauta,
 * vozes que entram no meio (alinhadas pelo x com as que fecharam) e, por fim, notas repartidas
 * pelas colunas.
 */
function resolve(voices: V[], E: number, fixed: Map<Event, [number, number] | null>, sp: number, pack: boolean): { voices: V[]; done: Set<V> } {
  const done = new Set<V>()
  const fitFull = (v: V) => {
    for (const r of VARIANTS) {
      applyVariant(v.events, fixed, r)
      if (Math.abs(sum(v.events) - E) < EPS) {
        relOnsets(v.events)
        return true
      }
    }
    applyVariant(v.events, fixed, null)
    return false
  }
  for (const v of voices) if (fitFull(v)) done.add(v)
  // vozes que continuam em outra pauta: junta duas que não se sobrepõem no x se, juntas, fecham
  for (let again = true; again; ) {
    again = false
    const open = voices.filter((v) => !done.has(v))
    // pares candidatos, do mais colado (fim de um perto do começo do outro) para o mais distante
    const pairs: { a: V; b: V; gap: number }[] = []
    for (const a of open)
      for (const b of open) {
        if (a === b) continue
        const gap = Math.min(...b.events.map((e) => e.x)) - Math.max(...a.events.map((e) => e.x))
        // só emenda arpejos: o fim de uma e o começo da outra são notas com barra
        const lastA = a.events.reduce((p, e) => (e.x > p.x ? e : p))
        const firstB = b.events.reduce((p, e) => (e.x < p.x ? e : p))
        const beamed = (e: Event) => !!e.stem && e.stem.group >= 0
        if (gap > 0 && gap < sp * 4 && beamed(lastA) && beamed(firstB)) pairs.push({ a, b, gap })
      }
    pairs.sort((p, q) => p.gap - q.gap)
    for (const { a, b } of pairs) {
      const merged: V = { staff: Math.min(a.staff, b.staff), events: [...a.events, ...b.events] }
      if (fitFull(merged)) {
        voices = voices.filter((v) => v !== a && v !== b)
        voices.push(merged)
        done.add(merged)
        again = true
        break
      }
    }
  }
  const anchorsOf = () => [...done].flatMap((v) => v.events)
  // vozes curtas (entram no meio do compasso): o começo vem do alinhamento com as que fecharam
  for (let again = true; again; ) {
    again = false
    for (const v of voices) {
      if (done.has(v)) continue
      const anchors = anchorsOf()
      let best: { r: [number, number] | null; off: number; hits: number } | null = null
      for (const r of VARIANTS) {
        applyVariant(v.events, fixed, r)
        const len = relOnsets(v.events)
        const offs: number[] = []
        for (const e of v.events) {
          const a = anchors.find((o) => Math.abs(o.x - e.x) < sp * 0.8)
          if (a) offs.push(a.onset - e.onset)
        }
        if (!offs.length) continue
        const off = median(offs)
        const agree = offs.filter((o) => Math.abs(o - off) < EPS).length
        if (agree < offs.length || off < -EPS || off + len > E + EPS) continue
        v.events.forEach((e) => (e.onset += off))
        const viol = orderViolations(v.events, anchors, sp)
        if (viol) continue
        if (!best || agree > best.hits) best = { r, off, hits: agree }
      }
      if (best) {
        applyVariant(v.events, fixed, best.r)
        relOnsets(v.events)
        v.events.forEach((e) => (e.onset += best!.off))
        done.add(v)
        again = true
      }
    }
  }
  if (!pack) return { voices, done }
  // ainda não fechou: tempo de cada nota pela coluna (o mesmo x de uma nota já conferida) e
  // as notas repartidas em vozes que não se atropelam
  for (const v of [...voices]) {
    if (done.has(v)) continue
    const anchors = anchorsOf()
    if (!anchors.length) continue
    let best: { r: [number, number] | null; parts: Event[][]; onsets: number[]; bad: number } | null = null
    for (const r of VARIANTS) {
      applyVariant(v.events, fixed, r)
      const parts: { evs: Event[]; end: number; up: boolean | undefined }[] = []
      let bad = 0
      let last: (typeof parts)[number] | undefined
      for (const e of [...v.events].sort((a, b) => a.x - b.x)) {
        const col = anchors.find((o) => Math.abs(o.x - e.x) < sp * 0.8)
        let t: number
        let into: (typeof parts)[number] | undefined
        const g = e.stem?.group ?? -1
        const sameGroup = g >= 0 ? parts.find((p) => p.evs.some((o) => o.stem?.group === g)) : undefined
        if (col) {
          t = col.onset
          into =
            (sameGroup && Math.abs(sameGroup.end - t) < EPS ? sameGroup : undefined) ??
            parts.find((p) => Math.abs(p.end - t) < EPS && p.up === e.stem?.up) ??
            parts.find((p) => Math.abs(p.end - t) < EPS) ??
            parts.find((p) => p.end < t + EPS && p.up === e.stem?.up) ??
            parts.find((p) => p.end < t + EPS)
        } else {
          into = sameGroup ?? last ?? parts[parts.length - 1]
          t = into ? into.end : 0
        }
        if (!into) {
          into = { evs: [], end: 0, up: e.stem?.up }
          parts.push(into)
        }
        into.evs.push(e)
        last = into
        e.onset = t
        into.end = t + dur(e)
        if (into.end > E + EPS) bad++
      }
      if (!best || bad < best.bad) best = { r, parts: parts.map((p) => p.evs), onsets: v.events.map((e) => e.onset), bad }
      if (!bad) break
    }
    if (best && !best.bad) {
      applyVariant(v.events, fixed, best.r)
      v.events.forEach((e, i) => (e.onset = best!.onsets[i]))
      voices = voices.filter((o) => o !== v)
      for (const p of best.parts) {
        const nv: V = { staff: v.staff, events: p }
        voices.push(nv)
        done.add(nv)
      }
    }
  }
  return { voices, done }
}

function timeMeasure(m: Measure, staves: Staff[], sp: number, tupletNums: Item[], carry: CarryState) {
  const E = m.expected
  const real = m.events.filter((e) => !e.grace)
  // números de quiáltera escritos: valem para o grupo de notas (barra) logo abaixo/acima
  for (const t of tupletNums) {
    const n = (t.sym as { value: number }).value
    if (n < 2) continue
    const normal = n === 2 ? 3 : n === 3 ? 2 : 2 ** Math.floor(Math.log2(n))
    const tx = (t.x0 + t.x1) / 2
    let best: Event[] | null = null
    let bd = Infinity
    for (const g of beamGroups(real)) {
      const gx0 = Math.min(...g.map((e) => e.x))
      const gx1 = Math.max(...g.map((e) => e.right))
      if (tx < gx0 - sp || tx > gx1 + sp) continue
      const ys = g.flatMap((e) => (e.stem ? [e.stem.y0, e.stem.y1] : []))
      const dy = Math.min(...ys.map((y) => Math.abs(y - t.y)))
      if (dy < bd && dy < sp * 4) {
        bd = dy
        best = g
      }
    }
    best?.forEach((e) => (e.tuplet = [n, normal]))
  }
  const fixed = new Map<Event, [number, number] | null>(real.map((e) => [e, e.tuplet]))

  // grupos de barra que cruzam pautas ficam na pauta da maioria das notas
  const home = new Map<Event, Staff>()
  for (const g of beamGroups(real)) {
    const cnt = new Map<Staff, number>()
    for (const e of g) cnt.set(e.staff, (cnt.get(e.staff) ?? 0) + 1)
    const st = [...cnt.entries()].sort((a, b) => b[1] - a[1] || a[0].index - b[0].index)[0][0]
    for (const e of g) home.set(e, st)
  }
  for (const e of real) if (!home.has(e)) home.set(e, e.staff)

  // vozes de cada pauta: primeiro a divisão mais simples; se algum compasso não fechar,
  // tenta outras divisões daquela pauta, alinhando com as vozes que já fecharam
  const staffEvents = staves.map((st) => real.filter((e) => home.get(e) === st).sort((a, b) => a.x - b.x))
  const parts = staves.map((st, si) => partitions(staffEvents[si], (st.top + st.bottom) / 2, sp))
  // primeira tentativa: uma voz por pauta se não há sobreposição; senão, pela direção das hastes
  const choice: number[] = staves.map((_, si) => {
    const evs = staffEvents[si]
    for (let i = 0; i < evs.length; i++)
      for (let j = i + 1; j < evs.length && evs[j].x - evs[i].x < sp * 0.7; j++) if (dirOf(evs[j], evs) !== dirOf(evs[i], evs) || !evs[i].stem || !evs[j].stem) return 1
    return 0
  })
  const build = () => {
    const vs: V[] = []
    staves.forEach((_, si) => {
      const p = parts[si][choice[si]] ?? []
      for (const evs of p) vs.push({ staff: si, events: [...evs] })
    })
    return vs
  }
  let { voices, done } = resolve(build(), E, fixed, sp, true)
  const disordered = (si: number) => {
    const evs = [...done].flatMap((v) => v.events)
    return [...done].some((v) => v.events.some((e) => home.get(e) === staves[si]) && orderViolations(v.events, evs.filter((e) => !v.events.includes(e)), sp) > 0)
  }
  for (let si = 0; si < staves.length; si++) {
    if (!voices.some((v) => v.staff === si && !done.has(v)) && !disordered(si)) continue
    // nota de cada divisão: vozes que não fecharam e notas fora de ordem
    const score = (r: { voices: V[]; done: Set<V> }) => {
      const evs = [...r.done].flatMap((v) => v.events)
      let viol = 0
      for (const v of r.done) viol += orderViolations(v.events, evs.filter((e) => !v.events.includes(e)), sp)
      return r.voices.filter((v) => !r.done.has(v)).reduce((n, v) => n + v.events.length, 0) * 1000 + viol
    }
    let bestK = choice[si]
    let bestScore = score({ voices, done })
    for (let k = 0; k < parts[si].length; k++) {
      if (k === choice[si]) continue
      const save = choice[si]
      choice[si] = k
      const sc = score(resolve(build(), E, fixed, sp, true))
      choice[si] = save
      if (sc < bestScore) {
        bestScore = sc
        bestK = k
      }
    }
    choice[si] = bestK
    ;({ voices, done } = resolve(build(), E, fixed, sp, true))
  }
  // pausa de semibreve sozinha numa voz = compasso inteiro
  for (const v of voices)
    if (v.events.length === 1 && v.events[0].kind === 'rest' && v.events[0].log === 0 && !done.has(v)) {
      v.events[0].measureRest = true
      v.events[0].base = E
      v.events[0].onset = 0
      done.add(v)
    }

  // anacruse (ou compasso incompleto junto de uma repetição): nenhuma voz fecha, mas todas
  // terminam juntas, sem nada para alinhar
  if (!done.size && voices.length) {
    const lens = voices.map((v) => {
      applyVariant(v.events, fixed, null)
      return relOnsets(v.events)
    })
    const max = Math.max(...lens)
    if (max < E - EPS) {
      voices.forEach((v, i) => {
        v.events.forEach((e) => (e.onset += max - lens[i]))
        done.add(v)
      })
    }
  }
  // o que sobrou não fecha: fica marcado para conferir, com os tempos pelo x
  const problems: string[] = []
  const voiceLen = (v: V) => v.events.reduce((t, e) => Math.max(t, e.onset + dur(e)), 0)
  for (const v of voices) {
    if (done.has(v)) continue
    applyVariant(v.events, fixed, null)
    const len = relOnsets(v.events)
    problems.push(`${v.events.length} nota(s) da ${v.staff === 0 ? 'pauta de cima' : 'pauta de baixo'} somam ${fmt(len)} tempos, mas o compasso tem ${fmt(E)}`)
    const anchors = [...done].flatMap((o) => o.events)
    if (anchors.length) {
      const cols = [...anchors].sort((a, b) => a.x - b.x)
      for (const e of v.events) {
        const before = cols.filter((o) => o.x <= e.x + sp * 0.3).pop()
        e.onset = before ? before.onset : 0
      }
    } else if (len > E + EPS) for (const e of v.events) e.onset = (e.onset * E) / len
  }

  // anacruse e compassos incompletos junto de barras de repetição ou fim de peça
  const total = Math.max(0, ...voices.map(voiceLen))
  if (!problems.length && voices.length && total < E - EPS) {
    if (carry.pieceStart || m.barRight !== 'normal' || m.repeatStart) m.implicit = true
    else {
      problems.push(`as notas somam ${fmt(total)} tempos, mas o compasso tem ${fmt(E)}`)
      m.short = true
    }
  }
  if (!voices.length) problems.push('compasso sem notas nem pausas')
  // conferência final: notas na mesma coluna começam juntas
  const all = voices.flatMap((v) => v.events).filter((e) => e.kind === 'chord')
  outer: for (let i = 0; i < all.length; i++)
    for (let j = i + 1; j < all.length; j++) {
      const a = all[i]
      const b = all[j]
      if (Math.abs(a.x - b.x) < sp * 0.25 && Math.abs(a.onset - b.onset) > EPS) {
        problems.push(`notas na mesma coluna com tempos diferentes (${fmt(a.onset)} e ${fmt(b.onset)})`)
        break outer
      }
    }

  // a ordem no papel tem que ser a ordem no tempo, entre todas as vozes
  if (!problems.length) {
    const evs = voices.flatMap((v) => v.events)
    for (const v of voices) {
      const others = evs.filter((e) => !v.events.includes(e))
      if (orderViolations(v.events, others, sp)) {
        problems.push('a ordem das notas no papel não bate com a soma das durações')
        break
      }
    }
  }
  // numeração das vozes: pauta 1 → 1, 2...; pauta 2 → 5, 6...
  m.voices = new Map()
  const perStaff = new Map<number, number>()
  for (const v of voices.sort((a, b) => a.staff - b.staff)) {
    const k = perStaff.get(v.staff) ?? 0
    perStaff.set(v.staff, k + 1)
    const id = v.staff * 4 + k + 1
    v.events.forEach((e) => (e.voice = id))
    m.voices.set(id, v.events)
  }
  // notas de enfeite: na voz do evento seguinte da mesma pauta
  for (const g of m.events.filter((e) => e.grace)) {
    const next = real.filter((e) => e.staff === g.staff && e.x > g.x).sort((a, b) => a.x - b.x)[0]
    g.voice = next?.voice ?? staves.indexOf(g.staff) * 4 + 1
    g.onset = next?.onset ?? 0
  }
  m.ok = !problems.length
  m.problem = problems[0]
  m.length = m.implicit ? total : E
}

const fmt = (n: number) => {
  const r = Math.round(n * 1000) / 1000
  return String(r).replace('.', ',')
}
