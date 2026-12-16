// Mensagens trocadas entre o site (janela de cima) e o leitor (iframe em /omr/).
// Este arquivo descreve só o formato das mensagens; o site mantém uma cópia própria
// em src/features/import/omr/protocol.ts, sem importar nada deste programa.

export interface ReadRequest {
  type: 'omr:read'
  id: string
  file: Blob
  /** nome do arquivo, para saber se é PDF */
  name: string
  /** no máximo quantas páginas ler (padrão 60) */
  maxPages?: number
}

export interface CancelRequest {
  type: 'omr:cancel'
  id: string
}

export interface ProgressMessage {
  type: 'omr:progress'
  id: string
  page: number
  pages: number
  /** 'pdf' (desenhando a página), 'models' (baixando modelos), 'reading' (lendo as notas) */
  stage: 'pdf' | 'models' | 'reading'
  /** 0 a 1 dentro da etapa */
  fraction: number
  /** MB baixados / total, na etapa 'models' */
  loadedMb?: number
  totalMb?: number
}

export interface StaffBox { index: number; cx: number; cy: number; w: number; h: number }

export interface PageResult {
  page: number
  /** a página como imagem PNG, para mostrar a partitura original */
  image: Blob
  width: number
  height: number
  ok: boolean
  error?: string
  musicXml?: string
  staves?: StaffBox[]
  /** x (0 a 1) da cabeça de cada <note> do MusicXML da página, ou null */
  noteColumns?: (number | null)[]
  crop?: { x0: number; y0: number; x1: number; y1: number }
  /**
   * como a página foi lida: 'vector' = pelos símbolos gravados no PDF (partitura feita em programa,
   * leitura exata); 'image' = reconhecimento pela imagem (PDF escaneado ou foto)
   */
  engine?: 'vector' | 'image'
  /** conferência da leitura vetorial: cabeças de nota no PDF, notas lidas e cada compasso */
  checks?: PageChecks
}

export interface PageChecks {
  /** cabeças de nota desenhadas na página */
  heads: number
  /** notas lidas (devem ser iguais às cabeças: nenhuma pulada) */
  notes: number
  /** cada compasso da página, na ordem; `ok` = as durações de cada voz fecham a fórmula de compasso */
  measures: { system: number; position: number; ok: boolean; problem?: string }[]
}

export interface ResultMessage {
  type: 'omr:result'
  id: string
  ok: boolean
  /** MusicXML de todas as páginas lidas, juntas numa partitura só */
  musicXml?: string
  pages: PageResult[]
  backend?: string
  error?: string
  ms: number
}

export interface ReadyMessage { type: 'omr:ready' }

export type ToReader = ReadRequest | CancelRequest
export type FromReader = ReadyMessage | ProgressMessage | ResultMessage
