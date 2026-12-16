// Nomes dos símbolos de uma fonte de partitura embutida no PDF.
//
// O pdf.js entrega cada símbolo com um código interno (fontChar) e o arquivo da fonte já
// convertido em OpenType. Fontes como a Emmentaler (LilyPond) guardam o nome de cada símbolo
// ("noteheads.s2", "accidentals.2"...) na tabela CFF; aqui lemos a cmap (código → glifo) e o
// charset da CFF (glifo → nome) para saber exatamente que símbolo foi desenhado.

const u16 = (d: DataView, o: number) => d.getUint16(o)
const u32 = (d: DataView, o: number) => d.getUint32(o)

function cmap(d: DataView, base: number): Map<number, number> {
  const out = new Map<number, number>()
  const n = u16(d, base + 2)
  let best = -1
  let bestFormat = 0
  for (let i = 0; i < n; i++) {
    const off = base + u32(d, base + 4 + i * 8 + 4)
    const format = u16(d, off)
    if ((format === 4 || format === 12) && format >= bestFormat) {
      best = off
      bestFormat = format
    }
  }
  if (best < 0) return out
  if (bestFormat === 4) {
    const segX2 = u16(d, best + 6)
    const ends = best + 14
    const starts = ends + segX2 + 2
    const deltas = starts + segX2
    const ranges = deltas + segX2
    for (let s = 0; s < segX2 / 2; s++) {
      const end = u16(d, ends + s * 2)
      const start = u16(d, starts + s * 2)
      const delta = d.getInt16(deltas + s * 2)
      const rangeOff = u16(d, ranges + s * 2)
      for (let c = start; c <= end && c !== 0xffff; c++) {
        let g: number
        if (rangeOff === 0) g = (c + delta) & 0xffff
        else {
          const at = ranges + s * 2 + rangeOff + (c - start) * 2
          g = u16(d, at)
          if (g) g = (g + delta) & 0xffff
        }
        if (g) out.set(c, g)
      }
    }
  } else {
    const groups = u32(d, best + 12)
    for (let i = 0; i < groups; i++) {
      const o = best + 16 + i * 12
      const start = u32(d, o)
      const end = u32(d, o + 4)
      const g0 = u32(d, o + 8)
      for (let c = start; c <= end; c++) out.set(c, g0 + c - start)
    }
  }
  return out
}

/** Lê um INDEX da CFF; devolve as fatias e onde ele termina. */
function index(d: DataView, o: number): { items: [number, number][]; end: number } {
  const count = u16(d, o)
  if (count === 0) return { items: [], end: o + 2 }
  const offSize = d.getUint8(o + 2)
  const read = (i: number) => {
    let v = 0
    for (let k = 0; k < offSize; k++) v = v * 256 + d.getUint8(o + 3 + i * offSize + k)
    return v
  }
  const data = o + 3 + (count + 1) * offSize - 1
  const items: [number, number][] = []
  for (let i = 0; i < count; i++) items.push([data + read(i), data + read(i + 1)])
  return { items, end: data + read(count) }
}

/** Só os operadores da Top DICT que interessam: charset (15) e CharStrings (17). */
function topDict(d: DataView, start: number, end: number): Map<number, number[]> {
  const out = new Map<number, number[]>()
  let ops: number[] = []
  let o = start
  while (o < end) {
    const b = d.getUint8(o)
    if (b <= 21) {
      let op = b
      o++
      if (b === 12) op = 1200 + d.getUint8(o++)
      out.set(op, ops)
      ops = []
    } else if (b === 28) {
      ops.push(d.getInt16(o + 1))
      o += 3
    } else if (b === 29) {
      ops.push(d.getInt32(o + 1))
      o += 5
    } else if (b === 30) {
      o++
      while (o < end) {
        const n = d.getUint8(o++)
        if ((n & 0x0f) === 0x0f || (n & 0xf0) === 0xf0) break
      }
      ops.push(0)
    } else if (b >= 32 && b <= 246) {
      ops.push(b - 139)
      o++
    } else if (b >= 247 && b <= 250) {
      ops.push((b - 247) * 256 + d.getUint8(o + 1) + 108)
      o += 2
    } else if (b >= 251 && b <= 254) {
      ops.push(-(b - 251) * 256 - d.getUint8(o + 1) - 108)
      o += 2
    } else o++
  }
  return out
}

function cffNames(d: DataView, base: number): (string | null)[] {
  const hdrSize = d.getUint8(base + 2)
  const names = index(d, base + hdrSize)
  const tops = index(d, names.end)
  const strings = index(d, tops.end)
  if (!tops.items.length) return []
  const top = topDict(d, tops.items[0][0], tops.items[0][1])
  const cs = top.get(17)?.[0]
  const charsetOff = top.get(15)?.[0] ?? 0
  if (cs === undefined) return []
  const nGlyphs = u16(d, base + cs)
  const str = (sid: number): string | null => {
    if (sid === 0) return '.notdef'
    if (sid < 391) return null // nomes padrão (letras, números): o texto do pdf.js já diz qual é
    const it = strings.items[sid - 391]
    if (!it) return null
    let s = ''
    for (let k = it[0]; k < it[1]; k++) s += String.fromCharCode(d.getUint8(k))
    return s
  }
  const out: (string | null)[] = ['.notdef']
  if (charsetOff <= 2) return out // charsets predefinidos (ISOAdobe etc.): só nomes padrão
  let o = base + charsetOff
  const format = d.getUint8(o++)
  if (format === 0) {
    while (out.length < nGlyphs) {
      out.push(str(u16(d, o)))
      o += 2
    }
  } else {
    while (out.length < nGlyphs) {
      const first = u16(d, o)
      const left = format === 1 ? d.getUint8(o + 2) : u16(d, o + 2)
      o += format === 1 ? 3 : 4
      for (let k = 0; k <= left && out.length < nGlyphs; k++) out.push(str(first + k))
    }
  }
  // O pdf.js (até a 6.x) grava o charset começando por ".notdef", o que empurra todos os nomes
  // uma posição para a frente. Se for o caso, desfaz o deslocamento.
  if (out[1] === '.notdef') out.splice(1, 1)
  return out
}

/** Para cada código de caractere da fonte (fontChar do pdf.js), o nome do símbolo na fonte. */
export function glyphNames(data: Uint8Array): Map<number, string> {
  const out = new Map<number, string>()
  try {
    const d = new DataView(data.buffer, data.byteOffset, data.byteLength)
    const n = u16(d, 4)
    let cmapOff = -1
    let cffOff = -1
    for (let i = 0; i < n; i++) {
      const rec = 12 + i * 16
      const tag = String.fromCharCode(d.getUint8(rec), d.getUint8(rec + 1), d.getUint8(rec + 2), d.getUint8(rec + 3))
      if (tag === 'cmap') cmapOff = u32(d, rec + 8)
      if (tag === 'CFF ') cffOff = u32(d, rec + 8)
    }
    if (cmapOff < 0 || cffOff < 0) return out
    const names = cffNames(d, cffOff)
    for (const [code, gid] of cmap(d, cmapOff)) {
      const name = names[gid]
      if (name) out.set(code, name)
    }
  } catch {
    // fonte que não sabemos ler: fica sem nomes
  }
  return out
}
