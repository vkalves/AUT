# Listas, preferências e métricas guardadas

## Listas de Agendamentos e Publicações

- A ação `list_posts` (função SQL `ig_list_posts`) devolve uma página da fila **inteira**, já filtrada por situação, conta, pasta, formato e busca, com o total. Antes os filtros olhavam só as linhas carregadas (300 próximas e 150 de cada situação), e uma conta com posts mais longe na fila aparecia vazia.
- `usePostList` (`src/features/agonia/post-list.ts`) mostra na hora o que já está carregado e troca pela resposta completa. Se o servidor não responder, fica a lista curta com o aviso "só os envios mais próximos".
- "Todos", em Publicações, sem filtro, continua sendo só um resumo do que está mais perto.
- "Sem pasta" vai como `except` (todas as contas que têm pasta), para incluir posts de contas que não estão mais na lista.
- Cancelar avisa quando é recusado e atualiza a lista nos dois casos.

## Preferências

- `avanca_user_preferences` guarda nome, foto e configurações de cada pessoa; `instagram_accounts.custom_name` guarda o nome dado à conta. As regras de acesso deixam só o dono ler e escrever.
- `null` quer dizer "nunca foi salvo"; texto vazio é uma escolha (foto removida). O que só existia no navegador é enviado uma vez, no primeiro acesso (`usePreferencesSync` e `reconcileOrganization`).
- O servidor é salvo primeiro. Se ele recusar, a tela avisa e nada parece salvo. A cópia do navegador serve só para abrir as telas sem esperar.
- A foto é reduzida para 256 px antes de ser salva.
- As opções "Limite diário", "Tentativas automáticas" e "Pausar contas com falhas" foram retiradas: nunca foram lidas pelo servidor, que já respeita a cota do Instagram, repete falhas passageiras e faz a conta bloqueada esperar 1 hora (`publication-policy.ts`).

## Métricas

- A última resposta do Instagram de cada conta fica em `ig_account_readings` (os vídeos já ficavam em `ig_video_metrics_snapshots`). As telas mostram esses números ao abrir e só consultam o Instagram para as contas com leitura de mais de 30 minutos (`METRICS_FRESH_MS`). "Atualizar métricas" consulta na hora.
- "Publicados hoje" usa `ig_published_today_readings`: a última contagem do Instagram, refeita a cada 15 minutos, mais os Reels que o próprio site publicou depois dela. Cada pedido consulta por no máximo 15 segundos; o que faltar fica para o próximo.
- Uma consulta que falha nunca substitui o que está guardado.
- De outras pessoas, só aparecem as contas que estão em um fluxo **ativo ou pausado** da pessoa e com a conexão funcionando (`ig_list_owner_shared_accounts`). Quem sai do fluxo, ou quando o fluxo termina, some do Dashboard e das Métricas na próxima atualização; os posts já publicados continuam no histórico.
