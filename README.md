# Leitor de partituras do ILoveScore (PDF e foto → MusicXML)

> Este repositório é a oferta de código-fonte (AGPL-3.0) da pasta `omr/` do site ILoveScore, que
> serve este leitor em `/omr/`. O código aqui é o mesmo usado em produção.

Programa **separado** do site ILoveScore. Ele lê uma partitura em PDF ou em foto, no navegador do
aluno, e devolve MusicXML. Usa o [homr-web](https://github.com/jymen/homr-web), a versão para
navegador do [homr](https://github.com/liebharc/homr), um reconhecedor óptico de partituras.

**Licença: AGPL-3.0** ([LICENSE](LICENSE)), a mesma do homr e do homr-web. Somente esta pasta
`omr/` é coberta pela AGPL. O restante do repositório não é.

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

Para não servir 190 MB pelo site, hospede os modelos num repositório de modelos do Hugging Face
(gratuito e com CORS):

1. Rode `npm run omr:models -- ./modelos` para baixar e conferir os arquivos (SHA-256).
2. Crie um repositório de modelos no Hugging Face e envie a pasta `modelos/` mantendo as subpastas
   (`<sha256>/<arquivo>.onnx`).
3. Na Vercel, defina `NEXT_PUBLIC_OMR_MODELS_URL=https://huggingface.co/<usuário>/<repo>/resolve/main/`.

Sem essa variável, o leitor busca os modelos em `/omr/models/`.

Três desses modelos são de OCR (RapidOCR, Apache-2.0) e vêm do pacote `rapidocr` 3.9.2 do PyPI. O
leitor roda com `ocr: false`, mas o reconhecedor de texto ainda é usado para conferir se uma pauta é
tablatura.

## Obrigação da AGPL

Quem usa o site recebe este leitor, então o código-fonte desta pasta precisa estar disponível
publicamente. Publique `omr/` num repositório público (por exemplo `ilovescore-omr`) e defina
`OMR_SOURCE_URL` no build para que o link apareça em `/omr/index.html`. O código do homr-web sem
alterações já está em https://github.com/jymen/homr-web.
