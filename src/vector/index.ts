// Leitor de PDF vetorial: usa os símbolos gravados no PDF em vez de reconhecer a imagem.

import type { PDFPageProxy } from 'pdfjs-dist'
import { extractPage, type Ops } from './extract'
import { newCarry, readPage, type CarryState } from './interpret'
import { newXmlContext, pageToMusicXml, type XmlContext } from './toMusicXml'

export interface VectorState {
  carry: CarryState
  xml: XmlContext
  /** número do próximo compasso (contando desde a 1ª página) */
  measure: number
}

export function newVectorState(): VectorState {
  return { carry: newCarry(), xml: newXmlContext(), measure: 1 }
}

export interface MeasureCheck {
  /** número do compasso na leitura (1, 2, 3... contando todas as páginas) */
  measure: number
  /** linha (sistema) da página e posição do compasso nela, a partir de 1 */
  system: number
  position: number
  ok: boolean
  problem?: string
}

export interface VectorPage {
  musicXml: string
  noteColumns: (number | null)[]
  staves: { index: number; cx: number; cy: number; w: number; h: number }[]
  /** cabeças de nota desenhadas no PDF e notas lidas (devem ser iguais) */
  heads: number
  notes: number
  measures: MeasureCheck[]
}

/**
 * Lê uma página. Devolve null quando a página não tem símbolos musicais gravados como fonte
 * (PDF escaneado, ou partitura desenhada só com curvas); aí vale o reconhecimento pela imagem.
 */
export async function readVectorPage(page: PDFPageProxy, OPS: Ops, state: VectorState): Promise<VectorPage | null> {
  const v = await extractPage(page, OPS)
  const music = readPage(v, state.carry)
  if (!music || !music.systems.some((s) => s.measures.length)) return null
  const { musicXml, noteColumns } = pageToMusicXml(music, v.width, state.xml)
  const measures: MeasureCheck[] = []
  music.systems.forEach((s, si) =>
    s.measures.forEach((m, mi) => {
      measures.push({ measure: state.measure, system: si + 1, position: mi + 1, ok: m.ok, problem: m.problem })
      state.measure++
    }),
  )
  const staves = music.systems.flatMap((s) => s.staves).map((st, i) => ({
    index: i,
    cx: (st.x0 + st.x1) / 2 / v.width,
    cy: (st.top + st.bottom) / 2 / v.height,
    w: (st.x1 - st.x0) / v.width,
    h: (st.bottom - st.top) / v.height,
  }))
  return { musicXml, noteColumns, staves, heads: music.headCount, notes: music.noteCount, measures }
}
