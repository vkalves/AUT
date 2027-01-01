# Minerar

Tela `/avanca/minerar`: a pessoa diz o nicho uma vez (palavras ou um @perfil de exemplo) e a Avança procura vídeos novos no Instagram, descobre quem posta sobre o assunto e mostra o que está subindo. Os escolhidos vão para a biblioteca do Modo Fluxo.

## Caminho dos dados

1. `mine_niche` guarda as palavras e a confirmação de que só se procura conteúdo de pessoas adultas.
2. **Minerar agora** (ou abrir a tela com a última busca há mais de 6 h) chama `mine` em `src/features/mining/miner.ts`:
   1. cada palavra é procurada (`busca`);
   2. cada @perfil de exemplo é lido junto com os que o Instagram considera parecidos;
   3. se a pessoa marcou, entra o Explorar do login;
   4. até 25 criadores são lidos: primeiro os que a busca acabou de trazer, depois os que já renderam. Faltando gente, entram os marcados e citados nos posts.
3. Os pedidos vão à extensão pela ponte `site.js` (`ler` → `lido`). `background.js` cuida do ritmo e injeta `minerar.js` numa aba do Instagram do mesmo navegador. As consultas usam o login aberto ali; nenhum cookie vai para a Avança.
4. `mine_found` e `mine_save` guardam o resultado. Cada pessoa só lê o que é dela (RLS).
5. Os posts marcados entram na mesma fila de Baixar mídias (`send-queue.ts`) e, quando terminam, recebem `sent_at`.

**Mais como este** repete o passo 4 só com criadores parecidos com o daquele post. **Descartar** esconde o post; **Não é do meu nicho** apaga o que veio do criador e impede que ele volte.

## Caminhos da busca por palavra

O Instagram troca os endereços da busca de tempos em tempos, então `avancaBuscar` tenta vários. O leitor (`avancaAchar`) procura publicações em qualquer ponto da resposta, sem depender do desenho dela.

| Ordem | Caminho | Quando |
| --- | --- | --- |
| `busca` | `/api/v1/fbsearch/web/top_serp/` | sempre |
| `hashtag` | `/api/v1/tags/web_info/` | sempre |
| `pagina` | `/explore/search/keyword/` | se os dois acima não trouxerem nada |
| `popular` | `/popular/{palavra}/`, pública, sem login | idem |
| `aba` | abre a página de busca e guarda o que ela recebe (`captura.js`) | idem |

Quando uma palavra não traz nada, a tela mostra a resposta de cada caminho ("busca 404 0 · hashtag 404 0…"): é por ali que se descobre o que mudou.

Os caminhos com login (`busca`, `hashtag`, Explorar e parecidos) foram escritos a partir do código público do site do Instagram e testados com respostas simuladas. A página `popular` foi conferida com páginas reais.

## Limites

| O quê | Valor | Onde |
| --- | --- | --- |
| Palavras ou exemplos | 12 | `mine_niche` |
| Criadores guardados | 800 | `mine_found` |
| Posts guardados | 90 dias | `mine_keep_posts` |
| Intervalo entre pedidos | 3 a 6 s | `READING.gap` |
| Pedidos por dia | 300 | `READING.daily` |
| Pausa quando o Instagram pede (429, confirmação ou recusa) | 1 h | `READING.pause` |
| Validade da leitura de um criador | 12 h | `pickCreators` |
| Seguidores | a cada 7 dias | `miner.ts` |

## Segurança

- `mine_unsafe` recusa palavras, legendas, nomes e apresentações que remetam a menores. Vale no banco, para qualquer caminho de entrada, e um criador com esse sinal é bloqueado. É preferível perder posts inofensivos ("10 anos de loja") a deixar passar um desses.
- Perfil privado nunca é guardado. Se um criador vira privado, os posts dele são apagados na leitura seguinte.

## Contas

- **Subindo agora**: visualizações por dia no ar.
- **x o normal**: visualizações do Reel divididas pela mediana dos 31 Reels mais próximos do mesmo criador. Fotos e carrosséis usam curtidas e comentários. Precisa de 5 posts; os de menos de dois dias só entram na mediana quando não há outros.
- **Viral**: 3x ou mais.
- **Estratégias**: parte dos posts de cada grupo que virou viral. Só vira sugestão o grupo com 15 posts ou mais que passa da média por mais do que o acaso costuma explicar.

## Se parar de funcionar

- Ajustar `extensions/tiktok-para-fluxo/minerar.js`, subir a versão no `manifest.json`, em `EXTENSION_VERSION` e, se a versão antiga não servir mais, em `NEEDED` (`miner.ts`), e rodar `python3 scripts/package-tiktok-extension.py`.
- As capas são endereços do Instagram que vencem em alguns dias; uma nova leitura traz outras.
- Um post pode aparecer aqui e falhar no envio: a importação do servidor é feita sem login e não alcança publicações com restrição de idade.

## Verificação

```bash
npx vitest run src/features/mining src/pages/Mining.test.tsx
```
