# Explorar nicho

A tela `/avanca/explorar` funciona como uma vitrine: a pessoa digita um nicho e vê os principais vídeos e perfis do TikTok, com os números públicos de cada um. Não baixa, não salva na biblioteca e não agenda nada.

## Como a pesquisa funciona

1. O nicho vira hashtags: a igual ao termo digitado vem primeiro, seguida das maiores que contêm todas as palavras dele. São até quatro.
2. Cada hashtag é lida em páginas de até 20 vídeos, nove páginas por rodada. **Buscar mais** lê outras nove.
3. Vídeos repetidos entre hashtags entram uma vez só. Os filtros de período, país e ordem agem sobre o que já foi lido.
4. A aba Perfis soma as visualizações dos vídeos encontrados de cada autor. Não é o total do perfil, nem o número de seguidores.

"Subindo mais rápido" ordena por visualizações por dia no ar. "Mais engajamento" divide curtidas, comentários e compartilhamentos pelas visualizações e ignora vídeos com menos de mil.

O último nicho abre sozinho ao entrar na tela, e um resultado com mais de 30 minutos é pesquisado de novo. Os nichos ficam em `localStorage`, por conta e por navegador.

## Fonte dos dados

As consultas vão do navegador para o TikWM (`challenge/search` e `challenge/posts`), sem cookies nem credenciais da Avança. O serviço recebe o IP do navegador e o nicho digitado. O plano gratuito aceita cerca de uma consulta por segundo; `nicheTiming` cuida do intervalo e das novas tentativas.

O TikWM não é um serviço oficial e pode mudar ou recusar consultas. A busca por perfil e por palavra-chave dele fica atrás de uma proteção anti-robô e não é usada. O vídeo abre no player oficial do TikTok, e as capas vêm direto dos servidores de imagem dele.

## Instagram

Não está incluído. A busca oficial por hashtag exige revisão da Meta (Instagram Public Content Access) e aceita 30 hashtags por conta a cada sete dias. Sem essa aprovação, seria preciso um serviço pago de coleta.

## Verificação

Rode `npm test -- src/features/explore src/pages/ExploreNiche.test.tsx src/components/layout/AppLayout.test.tsx`. Os testes simulam o TikWM. Para conferir com dados reais, abra a tela com uma conta aprovada e pesquise um nicho.
