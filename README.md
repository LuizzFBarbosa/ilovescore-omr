# Leitor de partituras do ILoveScore (PDF e foto → MusicXML)

> Este repositório é a oferta de código-fonte (AGPL-3.0) da pasta `omr/` do site ILoveScore, que
> serve este leitor em `/omr/`. O código aqui é o mesmo usado em produção.

Programa **separado** do site ILoveScore. Ele lê uma partitura em PDF ou em foto, no navegador do
aluno, e devolve MusicXML. Usa o [homr-web](https://github.com/jymen/homr-web), a versão para
navegador do [homr](https://github.com/liebharc/homr), um reconhecedor óptico de partituras.

**Licença: AGPL-3.0** ([LICENSE](LICENSE)), a mesma do homr e do homr-web. Somente esta pasta
`omr/` é coberta pela AGPL. O restante do repositório não é.

## Duas formas de ler

1. **PDF feito em programa de partitura** (LilyPond, MuseScore, Finale, Dorico...): as notas são
   lidas dos próprios símbolos gravados no PDF (`src/vector/`). Cada cabeça de nota, acidente,
   clave e pausa é um glifo de fonte com nome e posição exatos; hastes, barras de colcheia e
   barras de compasso são retângulos. Nenhuma nota é adivinhada: cada cabeça de nota desenhada vira
   uma nota, e cada compasso é conferido (a soma das durações de cada voz tem que dar a fórmula de
   compasso, e a ordem no papel tem que bater com a ordem no tempo). Os compassos que não fecham
   vêm marcados em `checks` para o aluno conferir. Não baixa modelos e lê dezenas de páginas em
   segundos.
2. **PDF escaneado ou foto**: reconhecimento pela imagem com o homr-web (abaixo). Os modelos só são
   baixados quando alguma página precisa dele.

Para conferir a leitura vetorial de um PDF sem abrir o site: `node check-pdf.mjs partitura.pdf`
(depois de `npm ci`).

## Como funciona

```
site (/piano/musicas/importar)                 leitor (/omr/index.html, iframe)
  readScore(file)  ── postMessage omr:read ──▶  pdf.js desenha cada página (PNG, ~250 dpi)
                                                homr-web lê as notas (onnxruntime-web, WebGPU ou WASM)
                   ◀── omr:progress ──────────  junta as páginas num MusicXML só
                   ◀── omr:result ────────────  { musicXml, pages: [{ image, staves, noteColumns }] }
```

- O site e o leitor só trocam mensagens (`src/protocol.ts`). O site não importa código daqui.
- Tudo roda no aparelho do aluno, sem servidor e sem custo.
- Os modelos ocupam uns 190 MB. Eles são baixados no primeiro uso e depois ficam guardados no cache do navegador.
- O leitor funciona melhor com partituras impressas e nítidas (PDF exportado ou escaneado). Fotos tortas
  e partituras de piano muito cheias geram erros, por isso o site mostra a página original para comparar.
- Limitações do homr: não lê linhas de oitava (8va), claves de oitava, glissandos e, às vezes, quiálteras.

## Comandos (na raiz do repositório)

```bash
npm run omr:build    # gera public/omr/ (roda sozinho antes do `npm run build`)
npm run omr:models   # baixa os modelos para public/omr/models/ (para testar localmente)
```

`public/omr/` não vai para o git: ele é gerado no build.

## Modelos em produção

Os modelos ficam no repositório público
[Luizzfbarbosa/ilovescore-omr-models](https://huggingface.co/Luizzfbarbosa/ilovescore-omr-models)
do Hugging Face (gratuito e com CORS), em subpastas `<sha256>/<arquivo>.onnx`. O site usa esse
endereço por padrão. Para usar outro lugar, defina `NEXT_PUBLIC_OMR_MODELS_URL`, por exemplo
`/omr/models/` depois de `npm run omr:models`.

Para atualizar os modelos: `npm run omr:models -- ./modelos` baixa e confere tudo (SHA-256). Depois,
envie a pasta `modelos/` ao repositório do Hugging Face, mantendo as subpastas.

Três desses modelos são de OCR (RapidOCR, Apache-2.0) e vêm do pacote `rapidocr` 3.9.2 do PyPI. O
leitor roda com `ocr: false`, mas o reconhecedor de texto ainda é usado para conferir se uma pauta é
tablatura.

## Obrigação da AGPL

Quem usa o site recebe este leitor, então o código-fonte desta pasta fica público em
https://github.com/LuizzFBarbosa/ilovescore-omr (link em `/omr/index.html`). Ao mudar esta pasta,
envie as mesmas mudanças para lá. O código do homr-web sem
alterações já está em https://github.com/jymen/homr-web.
