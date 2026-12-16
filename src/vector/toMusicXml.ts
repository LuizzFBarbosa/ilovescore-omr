// Escreve em MusicXML o que foi lido de uma página vetorial, e o x de cada <note> na página.

import type { Event, Measure, PageMusic } from './interpret'

const DIV = 3360 // divisões por semínima: cabe 1/64 com pontos e quiálteras de 3, 5 e 7
const TYPES: Record<number, string> = { [-1]: 'breve', 0: 'whole', 1: 'half', 2: 'quarter', 3: 'eighth', 4: '16th', 5: '32nd', 6: '64th', 7: '128th' }
const STEPS = 'CDEFGAB'
const EPS = 1e-4

const d = (q: number) => Math.max(0, Math.round(q * DIV))

function eventDur(e: Event): number {
  if (e.grace) return 0
  if (e.measureRest) return e.base
  let q = e.base * (2 - 1 / 2 ** e.dots)
  if (e.tuplet) q = (q * e.tuplet[1]) / e.tuplet[0]
  return q
}

export interface PageXml {
  musicXml: string
  /** x (0 a 1) da cabeça de cada <note>, na ordem do MusicXML */
  noteColumns: (number | null)[]
}

export interface XmlContext {
  /** a primeira página escreve divisions/staves; as outras só mudanças */
  first: boolean
  staves: number
  clefs: Map<number, string>
}

export function newXmlContext(): XmlContext {
  return { first: true, staves: 0, clefs: new Map() }
}

export function pageToMusicXml(music: PageMusic, pageWidth: number, ctx: XmlContext): PageXml {
  const cols: (number | null)[] = []
  const staves = Math.max(...music.systems.map((s) => s.staves.length))
  const measures: string[] = []
  let firstOfPage = true
  for (const sys of music.systems) {
    sys.measures.forEach((m, mi) => {
      const parts: string[] = []
      if (mi === 0) parts.push(`<print${firstOfPage ? ' new-page="yes"' : ' new-system="yes"'}/>`)
      firstOfPage = false
      // atributos: na primeira vez, e quando muda armadura, fórmula ou clave
      const attrs: string[] = []
      if (ctx.first) {
        attrs.push(`<divisions>${DIV}</divisions>`)
      }
      if (m.key !== undefined || ctx.first) attrs.push(`<key><fifths>${m.fifths}</fifths></key>`)
      if (m.time) attrs.push(`<time><beats>${m.time[0]}</beats><beat-type>${m.time[1]}</beat-type></time>`)
      else if (ctx.first) attrs.push(`<time><beats>${Math.round(m.expected)}</beats><beat-type>4</beat-type></time>`)
      if (ctx.first || staves !== ctx.staves) attrs.push(`<staves>${staves}</staves>`)
      for (let si = 0; si < staves; si++) {
        const c = m.clefs.get(si)
        if (!c) continue
        const txt = `<clef number="${si + 1}"><sign>${c.sign}</sign><line>${c.line}</line></clef>`
        if (ctx.clefs.get(si) !== txt) {
          attrs.push(txt)
          ctx.clefs.set(si, txt)
        }
      }
      ctx.staves = staves
      ctx.first = false
      if (attrs.length) parts.push(`<attributes>${attrs.join('')}</attributes>`)
      if (m.repeatStart) parts.push(`<barline location="left"><bar-style>heavy-light</bar-style><repeat direction="forward"/></barline>`)
      const len = m.length
      let cursor = 0
      let maxPos = 0
      const voiceIds = [...new Set(m.events.map((e) => e.voice))].sort((a, b) => a - b)
      for (const vid of voiceIds) {
        if (cursor > 0) parts.push(`<backup><duration>${d(cursor)}</duration></backup>`)
        cursor = 0
        const evs = m.events.filter((e) => e.voice === vid).sort((a, b) => a.onset - b.onset || (a.grace === b.grace ? a.x - b.x : a.grace ? -1 : 1))
        for (const e of evs) {
          if (!e.grace) {
            if (e.onset > cursor + EPS) {
              parts.push(`<forward><duration>${d(e.onset - cursor)}</duration><voice>${vid}</voice></forward>`)
              cursor = e.onset
            } else if (e.onset < cursor - EPS) {
              parts.push(`<backup><duration>${d(cursor - e.onset)}</duration></backup>`)
              cursor = e.onset
            }
          }
          parts.push(...noteXml(e, vid, sys.staves.indexOf(e.staff) + 1, pageWidth, cols))
          cursor += eventDur(e)
          maxPos = Math.max(maxPos, cursor)
        }
      }
      if (maxPos < len - EPS && voiceIds.length) {
        parts.push(`<forward><duration>${d(len - cursor)}</duration></forward>`)
      }
      const bar = barXml(m)
      if (bar) parts.push(bar)
      const status = m.ok ? '' : ` <!-- conferir: ${m.problem?.replace(/--/g, '-')} -->`
      measures.push(`<measure number="0"${m.implicit ? ' implicit="yes"' : ''}>${status}${parts.join('')}</measure>`)
    })
  }
  const partList = `<part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>`
  const xml = `<?xml version="1.0" encoding="UTF-8"?><score-partwise version="3.1">${partList}<part id="P1">${measures.join('')}</part></score-partwise>`
  return { musicXml: xml, noteColumns: cols }
}

function barXml(m: Measure): string {
  switch (m.barRight) {
    case 'double':
      return `<barline location="right"><bar-style>light-light</bar-style></barline>`
    case 'final':
      return `<barline location="right"><bar-style>light-heavy</bar-style></barline>`
    case 'repeat-end':
    case 'repeat-both':
      return `<barline location="right"><bar-style>light-heavy</bar-style><repeat direction="backward"/></barline>`
  }
  return ''
}

function noteXml(e: Event, voice: number, staff: number, pageWidth: number, cols: (number | null)[]): string[] {
  const out: string[] = []
  const q = eventDur(e)
  const type = TYPES[Math.max(-1, Math.min(7, e.log))]
  const common = (chord: boolean, inner: string, tie: string, notations: string, x: number, acc = '') => {
    cols.push(x / pageWidth)
    return (
      `<note>${e.grace ? '<grace/>' : ''}${chord ? '<chord/>' : ''}${inner}` +
      (e.grace ? '' : `<duration>${d(q)}</duration>`) +
      tie +
      `<voice>${voice}</voice>` +
      (e.measureRest ? '' : `<type>${type}</type>`) +
      '<dot/>'.repeat(e.measureRest ? 0 : e.dots) +
      acc +
      (e.tuplet ? `<time-modification><actual-notes>${e.tuplet[0]}</actual-notes><normal-notes>${e.tuplet[1]}</normal-notes></time-modification>` : '') +
      (e.stem ? `<stem>${e.stem.up ? 'up' : 'down'}</stem>` : '') +
      `<staff>${staff}</staff>` +
      (notations ? `<notations>${notations}</notations>` : '') +
      `</note>`
    )
  }
  if (e.kind === 'rest') {
    out.push(common(false, e.measureRest ? '<rest measure="yes"/>' : '<rest/>', '', '', (e.x + e.right) / 2))
    return out
  }
  e.heads.forEach((h, i) => {
    const alter = h.alter ? `<alter>${h.alter}</alter>` : ''
    const pitch = `<pitch><step>${STEPS[h.step]}</step>${alter}<octave>${h.octave}</octave></pitch>`
    const tie = (h.tieStop ? '<tie type="stop"/>' : '') + (h.tieStart ? '<tie type="start"/>' : '')
    let notations = (h.tieStop ? '<tied type="stop"/>' : '') + (h.tieStart ? '<tied type="start"/>' : '')
    if (h.finger !== undefined) notations += `<technical><fingering>${h.finger}</fingering></technical>`
    let acc = ''
    if (h.acc !== null) acc = `<accidental>${{ [-2]: 'flat-flat', [-1]: 'flat', 0: 'natural', 1: 'sharp', 2: 'double-sharp' }[h.acc] ?? 'natural'}</accidental>`
    out.push(common(i > 0, pitch, tie, notations, (h.item.x0 + h.item.x1) / 2, acc))
  })
  return out
}
