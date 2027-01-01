# Minerar

Tela `/avanca/minerar`: acompanha perfis públicos do Instagram, mostra os posts que passaram do normal de cada perfil e manda os escolhidos para a biblioteca do Modo Fluxo.

## Caminho dos dados

1. A pessoa adiciona os perfis (`mine_add`) e confirma que são públicos e de pessoas adultas.
2. Com a tela aberta, `src/features/mining/reader.ts` pede à extensão um perfil de cada vez (`ler_perfil`, pela ponte `site.js`).
3. `background.js` cuida do ritmo e injeta `minerar.js` numa aba do Instagram do mesmo navegador. As consultas usam o login aberto ali; nenhum cookie vai para a Avança.
4. A tela salva o resultado com `mine_save`. Cada pessoa só lê o que é dela (RLS).
5. Os posts marcados entram na mesma fila de Baixar mídias (`send-queue.ts`) e, quando terminam, recebem `sent_at`.

Sem login o Instagram não entrega os posts de um perfil, por isso a leitura não acontece no servidor.

## Limites

| O quê | Valor | Onde |
| --- | --- | --- |
| Perfis por pessoa | 100 | `mine_add` |
| Posts guardados | 90 dias | `mine_save` |
| Intervalo entre perfis | 3 a 6 s | `READING.gap` |
| Leituras por dia | 250 | `READING.daily` |
| Pausa quando o Instagram pede (401, 403, 429 ou confirmação) | 1 h | `READING.pause` |
| Validade de uma leitura | 6 h | `reader.ts` |
| Seguidores | a cada 20 h | `reader.ts` |

Perfil privado nunca é guardado. Se um perfil acompanhado vira privado, os posts dele são apagados na leitura seguinte. Remover apaga o que foi lido e impede que ele volte como sugestão.

## Contas

- **x o normal**: visualizações do Reel divididas pela mediana dos 31 Reels mais próximos do mesmo perfil. Fotos e carrosséis usam curtidas e comentários. Precisa de 5 posts; os de menos de dois dias só entram na mediana quando não há outros.
- **Viral**: 3x ou mais.
- **Crescimento**: entre a primeira e a última leitura de seguidores do período; precisa de dias diferentes.
- **Estratégias**: parte dos posts de cada grupo que virou viral. Só vira sugestão o grupo com 15 posts ou mais que passa da média por mais do que o acaso costuma explicar.

## Se parar de funcionar

- "O Instagram mudou a forma de mostrar os perfis": ajustar `avancaPost` e `avancaLerPerfil` em `extensions/tiktok-para-fluxo/minerar.js`, subir a versão no `manifest.json` e em `EXTENSION_VERSION` e rodar `python3 scripts/package-tiktok-extension.py`.
- As capas são endereços do Instagram que vencem em alguns dias; uma nova leitura traz outras.
- Um post pode aparecer aqui e falhar no envio: a importação do servidor é feita sem login e não alcança publicações com restrição de idade.

## Verificação

```bash
npx vitest run src/features/mining src/pages/Mining.test.tsx
```
