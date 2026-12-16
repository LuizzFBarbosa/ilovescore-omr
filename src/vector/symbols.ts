// Qual símbolo musical é cada glifo do PDF. Aceita os nomes da fonte Emmentaler (LilyPond, nomes
// antigos e novos) e as fontes SMuFL (MuseScore, Dorico, Finale novo...), pelo nome ou pelo código.

export type Sym =
  | { kind: 'head'; type: 0 | 1 | 2 | -1 } // 0 = semibreve, 1 = mínima, 2 = semínima ou menor, -1 = breve
  | { kind: 'acc'; alter: number }
  | { kind: 'clef'; sign: 'G' | 'F' | 'C'; change: boolean }
  | { kind: 'rest'; log: number } // 0 = pausa de semibreve, 1 = mínima, 2 = semínima, 3 = colcheia...; -1 = breve
  | { kind: 'dot' }
  | { kind: 'flag'; log: number; up: boolean } // 3 = colcheia (um colchete)
  | { kind: 'timesig'; beats: number; beatType: number } // C e C cortado
  | { kind: 'digit'; value: number; smufl: boolean }
  | { kind: 'brace' }
  | { kind: 'other' }

const EMM_ACC: Record<string, number> = {
  '0': 0, natural: 0,
  '2': 1, sharp: 1,
  'M2': -1, flat: -1,
  '4': 2, doublesharp: 2,
  'M4': -2, flatflat: -2,
}

const SMUFL: Record<number, Sym> = {
  0xe0a0: { kind: 'head', type: -1 },
  0xe0a2: { kind: 'head', type: 0 },
  0xe0a3: { kind: 'head', type: 1 },
  0xe0a4: { kind: 'head', type: 2 },
  0xe050: { kind: 'clef', sign: 'G', change: false },
  0xe05c: { kind: 'clef', sign: 'C', change: false },
  0xe062: { kind: 'clef', sign: 'F', change: false },
  0xe07a: { kind: 'clef', sign: 'G', change: true },
  0xe07b: { kind: 'clef', sign: 'C', change: true },
  0xe07c: { kind: 'clef', sign: 'F', change: true },
  0xe08a: { kind: 'timesig', beats: 4, beatType: 4 },
  0xe08b: { kind: 'timesig', beats: 2, beatType: 2 },
  0xe260: { kind: 'acc', alter: -1 },
  0xe261: { kind: 'acc', alter: 0 },
  0xe262: { kind: 'acc', alter: 1 },
  0xe263: { kind: 'acc', alter: 2 },
  0xe264: { kind: 'acc', alter: -2 },
  0xe4e2: { kind: 'rest', log: -1 },
  0xe4e3: { kind: 'rest', log: 0 },
  0xe4e4: { kind: 'rest', log: 1 },
  0xe4e5: { kind: 'rest', log: 2 },
  0xe4e6: { kind: 'rest', log: 3 },
  0xe4e7: { kind: 'rest', log: 4 },
  0xe4e8: { kind: 'rest', log: 5 },
  0xe4e9: { kind: 'rest', log: 6 },
  0xe1e7: { kind: 'dot' },
  0xe240: { kind: 'flag', log: 3, up: true },
  0xe241: { kind: 'flag', log: 3, up: false },
  0xe242: { kind: 'flag', log: 4, up: true },
  0xe243: { kind: 'flag', log: 4, up: false },
  0xe244: { kind: 'flag', log: 5, up: true },
  0xe245: { kind: 'flag', log: 5, up: false },
  0xe246: { kind: 'flag', log: 6, up: true },
  0xe247: { kind: 'flag', log: 6, up: false },
  0xe000: { kind: 'brace' },
}
for (let d = 0; d <= 9; d++) SMUFL[0xe080 + d] = { kind: 'digit', value: d, smufl: true }

const SMUFL_NAMES: Record<string, number> = {
  noteheadDoubleWhole: 0xe0a0, noteheadWhole: 0xe0a2, noteheadHalf: 0xe0a3, noteheadBlack: 0xe0a4,
  gClef: 0xe050, cClef: 0xe05c, fClef: 0xe062, gClefChange: 0xe07a, cClefChange: 0xe07b, fClefChange: 0xe07c,
  timeSigCommon: 0xe08a, timeSigCutCommon: 0xe08b,
  accidentalFlat: 0xe260, accidentalNatural: 0xe261, accidentalSharp: 0xe262, accidentalDoubleSharp: 0xe263, accidentalDoubleFlat: 0xe264,
  restDoubleWhole: 0xe4e2, restWhole: 0xe4e3, restHalf: 0xe4e4, restQuarter: 0xe4e5, rest8th: 0xe4e6, rest16th: 0xe4e7, rest32nd: 0xe4e8, rest64th: 0xe4e9,
  augmentationDot: 0xe1e7, brace: 0xe000,
  flag8thUp: 0xe240, flag8thDown: 0xe241, flag16thUp: 0xe242, flag16thDown: 0xe243, flag32ndUp: 0xe244, flag32ndDown: 0xe245, flag64thUp: 0xe246, flag64thDown: 0xe247,
}

const DIGIT_NAMES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine']

/** É uma fonte de símbolos musicais (e não de texto)? */
export function isMusicFont(font: string): boolean {
  return /emmentaler|feta|aybabtu|bravura|leland|petaluma|gootville|sebastian|mscore|maestro|opus|smufl|finale|lilyjazz|gonville|beethoven/i.test(font)
}

export function classify(name: string, font: string): Sym {
  // Emmentaler / feta (LilyPond)
  let m: RegExpMatchArray | null
  if ((m = name.match(/^noteheads\.([sdu])(M1|0|1|2)/))) return { kind: 'head', type: m[2] === 'M1' ? -1 : (Number(m[2]) as 0 | 1 | 2) }
  if ((m = name.match(/^accidentals\.(?:hufnagel|medicaea|vaticana|mensural|kievan)?([A-Za-z0-9]+)$/))) {
    const alter = EMM_ACC[m[1]]
    return alter === undefined ? { kind: 'other' } : { kind: 'acc', alter }
  }
  if ((m = name.match(/^clefs\.([GFC])(_change)?$/))) return { kind: 'clef', sign: m[1] as 'G' | 'F' | 'C', change: !!m[2] }
  if ((m = name.match(/^rests\.(M[1-3]|[0-9])(o|neomensural.*|mensural.*)?$/))) return { kind: 'rest', log: m[1].startsWith('M') ? -Number(m[1].slice(1)) : Number(m[1]) }
  if (name === 'dots.dot') return { kind: 'dot' }
  if ((m = name.match(/^flags\.([ud])([3-9])$/))) return { kind: 'flag', log: Number(m[2]), up: m[1] === 'u' }
  if (name === 'timesig.C44' || name === 'timesig.C44') return { kind: 'timesig', beats: 4, beatType: 4 }
  if (name === 'timesig.C22') return { kind: 'timesig', beats: 2, beatType: 2 }
  if (/^brace\d+$/.test(name)) return { kind: 'brace' }
  // SMuFL pelo nome do glifo
  if (SMUFL_NAMES[name] !== undefined) return SMUFL[SMUFL_NAMES[name]]
  if ((m = name.match(/^uni([0-9A-Fa-f]{4,5})$/)) && SMUFL[parseInt(m[1], 16)]) return SMUFL[parseInt(m[1], 16)]
  if ((m = name.match(/^timeSig(\d)$/))) return { kind: 'digit', value: Number(m[1]), smufl: true }
  // SMuFL pelo código (texto com ToUnicode)
  if (name.length <= 2 && isMusicFont(font)) {
    const cp = name.codePointAt(0)!
    if (SMUFL[cp]) return SMUFL[cp]
  }
  // números: compasso (feta-alphabet / fonte musical) ou quiáltera/dedilhado (texto)
  if (/^[0-9]$/.test(name)) return { kind: 'digit', value: Number(name), smufl: false }
  const dn = DIGIT_NAMES.indexOf(name)
  if (dn >= 0) return { kind: 'digit', value: dn, smufl: false }
  return { kind: 'other' }
}
