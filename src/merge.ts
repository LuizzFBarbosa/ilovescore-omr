// Junta o MusicXML de várias páginas numa partitura só: os compassos de cada parte
// da página seguinte são acrescentados à parte correspondente da primeira página.

export function mergePages(xmls: string[]): string {
  if (xmls.length === 0) throw new Error('nenhuma página lida')
  const parser = new DOMParser()
  const base = parser.parseFromString(xmls[0], 'application/xml')
  const baseParts = [...base.getElementsByTagName('part')]
  for (const xml of xmls.slice(1)) {
    const doc = parser.parseFromString(xml, 'application/xml')
    const parts = [...doc.getElementsByTagName('part')]
    parts.forEach((part, i) => {
      let target = baseParts[i]
      if (!target) {
        // página com mais partes que a primeira: copia a parte e a declaração dela
        const id = part.getAttribute('id')
        const decl = [...doc.getElementsByTagName('score-part')].find((p) => p.getAttribute('id') === id)
        const list = base.getElementsByTagName('part-list')[0]
        if (decl && list) list.appendChild(base.importNode(decl, true))
        target = base.documentElement.appendChild(base.importNode(part, true)) as Element
        baseParts.push(target)
        return
      }
      for (const m of [...part.getElementsByTagName('measure')]) target.appendChild(base.importNode(m, true))
    })
  }
  // numera os compassos em sequência, mantendo a anacruse (implicit) como 0
  for (const part of baseParts) {
    let n = 1
    for (const m of [...part.getElementsByTagName('measure')]) {
      if (m.getAttribute('implicit') === 'yes' && n === 1) { m.setAttribute('number', '0'); continue }
      m.setAttribute('number', String(n++))
    }
  }
  return new XMLSerializer().serializeToString(base)
}
