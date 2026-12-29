# Editar um fluxo que já existe

**Editar**, no cartão do fluxo, muda contas, horários, nome e legendas sem criar outro
fluxo. Vale para fluxos ativos e pausados. Nada do que já foi publicado, está em envio
ou já foi entregue à Meta muda.

## Horários

Intervalo, horários fixos, fuso, descanso entre lotes e repetição. As postagens que
esperam na fila passam para o novo ritmo na mesma ordem, com a mesma legenda e o mesmo
atraso sorteado. A próxima conta a partir da última postagem de cada conta. A que está no
horário de sair fica onde está. Um contêiner que ficaria mais de 24 horas parado é
preparado de novo, porque a Meta o descarta.

## Nome e legendas

A legenda nova vale também para a fila, menos onde o texto veio do próprio vídeo ou da
pasta dele, e onde a Meta já recebeu a postagem.

## Retirar contas

A conta sai só deste fluxo e continua conectada ao site. As postagens dela que ainda não
começaram são canceladas (`removed_from_flow`). Em fluxos divididos elas passam para o fim
da fila das contas que ficam. O fluxo precisa de pelo menos uma conta
(`last_flow_account`). Quem sai pode voltar e continua de onde parou.

## Adicionar mídias

As mídias novas podem ir para o fim da fila (padrão), misturadas ou primeiro. Só a ordem
muda: os horários da fila são os mesmos, e o que já foi entregue à Meta não troca de lugar.

## O estado depois de receber mídias ou contas

| Antes | Depois |
| --- | --- |
| Ativo | Ativo |
| Pausado por uma pessoa | Continua pausado; a fila espera a retomada |
| Parado pelo robô | Volta a rodar, se algo entrou |
| Concluído | Volta a rodar, se algo entrou |
| Cancelado | Recusa (`campaign_not_active`) |

Antes, um fluxo parado pelo robô não aceitava mídias nem contas, e retomar o parava de
novo no minuto seguinte.

## Banco e publicação

`20261229000004_manage_flow.sql` só cria funções, restritas a `service_role`:
`ig_edit_flow`, `ig_retime_flow`, `ig_remove_flow_accounts` e `ig_extend_flow` (que usa
`ig_append_flow_media` e `ig_enter_flow`). Cada uma trava o fluxo e faz tudo em uma
transação. Não altera agendamentos ao ser publicada. O banco precisa ir antes do
publicador.
