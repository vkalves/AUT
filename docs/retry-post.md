# Tentar de novo

Em Publicações, os posts das próprias contas que falharam ou ficaram sem confirmação têm o
botão “Tentar de novo”. Vale para posts avulsos e de fluxo.

Antes de reenviar, o servidor pergunta ao Instagram o que houve com o envio anterior:

- Já saiu: o post é marcado como publicado e nada é enviado.
- Não saiu: volta para a fila, com 3 minutos entre os posts da mesma conta.
- Enviado há menos de 1 hora sem resposta: pede para esperar.
- Sem resposta: a pessoa confere no Instagram e confirma. É a única forma de reenviar um post
  que pode ter saído.

Um post de fluxo é reenviado como avulso, então não muda a ordem nem a contagem do fluxo. As
opções do fluxo (Reel Teste, limpeza do arquivo) ficam guardadas em `flow_origin`, inclusive
se o fluxo for apagado. Num fluxo apagado antes desta novidade não dá para saber se era Reel
Teste, e o site avisa antes de enviar.

## Todas as falhas de uma conta

Em Publicações → Falharam, “Reenviar falhas de uma conta” devolve para a fila todos os vídeos
que falharam em uma conta própria, um a cada 30 minutos, 1, 2, 4 ou 8 horas, do mais antigo
para o mais novo.

- O mesmo vídeo que falhou várias vezes volta uma vez só. As cópias antigas saem da lista de
  falhas, como canceladas (`sent_again`).
- Um post que ninguém sabe se saiu, ou que era de um fluxo apagado, fica de fora: continua
  sendo pedido um por um.
- Um vídeo que já saiu na conta depois da falha não volta.
- Um arquivo que não está mais guardado é marcado (`media_unavailable`) e não volta.
- Uma conta que o Instagram está recusando, ou que precisa reconectar, não pode ser escolhida.

A página pede de 60 em 60 até acabar; se parar no meio, o que já voltou fica na fila e o resto
continua na lista.

## Posts sem confirmação

Uma hora depois do envio, o robô procura no perfil os Reels, Feeds e Carrosséis que o Instagram
não confirmou, uma conta por minuto, e cada post uma vez só:

- Mesma legenda, no horário do envio: vira publicado, com a hora do Instagram.
- A lista do perfil cobre o horário e nada saiu nele: vira falha comum (`not_on_profile`) e
  pode ser reenviado sem perguntar.
- Qualquer dúvida (outro post no mesmo horário, lista que não chega até lá, Reel Teste que não
  aparece no perfil): fica como estava, para a pessoa conferir. Stories não são procurados.

Uma conta que não respondeu é procurada de novo depois de 3 horas.

Banco: `20270101000002_retry_post.sql` e `20270101000007_failed_posts.sql`. Servidor: ações
`retry_post`, `failures` e `retry_account`; a busca é `searchProfiles`, com a regra em
`profile-search.ts`.
