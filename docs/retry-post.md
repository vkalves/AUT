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

Banco: `20270101000002_retry_post.sql`. Servidor: ação `retry_post`.
