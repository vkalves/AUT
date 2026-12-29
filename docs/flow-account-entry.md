# Entrada de contas em fluxos que já existem

**Adicionar contas**, no cartão do fluxo, mostra quem pode entrar, quantos vídeos
cada conta recebe e quando ela começa. Vale para fluxos ativos, pausados e concluídos;
só o cancelado não recebe nada. Quem já está no fluxo mantém os seus agendamentos. O
estado depois da entrada segue a regra de `flow-editing.md`.

## A fila da conta nova

A conta nova recebe uma fila própria, montada com o mesmo planejador que cria o
fluxo (`flow-entry.ts` chama `buildFlowJobs`): ordem, legenda sorteada, variações,
capa, lotes e atraso de 1 a 15 minutos. Ela não copia a fila de outra conta.

- **Vídeos:** todos do fluxo (padrão) ou só os que faltam sair. "Os que faltam" são
  os da conta com a maior fila, incluindo os atrasados.
- **Início:** se faltam mais de 2 horas para a próxima postagem do fluxo, a conta já
  posta nela. Se faltam 2 horas ou menos, pula essa e começa na seguinte. Conta o
  horário planejado, sem o atraso sorteado. A janela mostra o que vai acontecer e deixa
  escolher o contrário. Pular não descarta vídeo: a fila só começa um horário depois.
- **Conta que volta ao fluxo:** continua de onde parou. O que ela já postou neste
  ciclo e o que falhou nela não entram de novo. Em loop, se já tinha postado tudo,
  começa outro ciclo.
- **Evitar repetição:** o que a conta já usou em outros fluxos fica de fora.

## Quem não entra

Conta pausada, desconectada, com acesso vencido, sem permissão, fora do ar, com 200
seguidores ou menos em Reels Teste, ou sem vídeo novo para receber. A janela mostra o
motivo e o caminho para resolver. Uma conta com problema não impede as outras: a
resposta traz as que entraram e, em `refused`, as que ficaram de fora.

## Fluxos divididos

A conta nova assume parte dos vídeos que ainda não começaram, tirados do fim das
filas, com a mesma regra das 2 horas para o início. Sem vídeos suficientes para dividir, a
entrada é recusada em fluxos sem repetição (`no_split_media`); em loop, a conta
participa do ciclo seguinte.

## Convite por código

O código só pede a entrada. A pessoa oferece contas próprias, não vê os dados do fluxo e
fica sabendo que o dono verá o nome (ou o e-mail) dela. Nada é publicado antes da resposta.

O dono vê o pedido no Modo Fluxo e em Compartilhar, com um número no menu: quem pediu,
quais contas e quantos seguidores. Pode aceitar só parte delas ou recusar. Aceitar monta
a fila naquele momento, com as mesmas regras (todos os vídeos e a regra das 2 horas). Num
fluxo pausado as contas entram e ele continua pausado. Uma conta que perdeu a conexão
enquanto esperava continua no pedido. Quem pediu pode desistir.

Quem já participava antes desta regra continua igual.

## Banco e publicação

`20261229000002_flow_account_entry.sql` cria `ig_flow_entry` (leitura para planejar),
`ig_enter_flow` (grava contas e filas numa transação), `ig_flow_invite_target` e
`ig_join_flow`, restritas a `service_role`. Não altera agendamentos existentes. O plano
leva a versão das configurações lidas; se algo mudar no meio, nada é gravado e o
publicador planeja de novo, até três vezes.

`20261229000003_flow_entry_two_hours.sql` aplica a regra das 2 horas aos fluxos
divididos. Nos outros, ela está em `defaultStart`, em `flow-entry.ts`.

`ig_add_flow_accounts` e `ig_accept_flow_invite` atendem a versão anterior do
publicador durante a troca e não têm mais uso depois dela. `ig_sync_flow_accounts`
continua dividindo os vídeos dos fluxos divididos.

`20270101000003_flow_join_requests.sql` cria a tabela `ig_flow_join_requests` e as funções
`ig_request_flow_entry`, `ig_flow_join_requests_of`, `ig_admit_flow`,
`ig_drop_flow_requests` e `ig_flow_requests_waiting`, também só para `service_role`.
`ig_join_flow` fica apenas para o servidor antigo durante a publicação.
