# Horários e retomada do modo Fluxo

Cada conta recebe um sorteio de 1 a 15 minutos por vídeo. O campo
`flow_base_at` registra o horário nominal e `scheduled_at` registra o alvo
com atraso. A fila só inicia o envio após o alvo. O processamento da Meta,
a cota e a verificação a cada minuto podem adiar a confirmação.

- Em **Horários fixos**, a data de início, a prévia e os horários diários usam
  o fuso escolhido no fluxo. O intervalo mínimo é de três minutos.
- Em **GAP**, o intervalo vale entre os horários planejados. O sorteio de cada
  vídeo não se soma ao do anterior, e o tempo de processamento da Meta não
  empurra a fila. Entre duas publicações reais do mesmo fluxo e conta ficam pelo
  menos dois terços do intervalo, e nunca mais de 15 minutos abaixo dele. Se a
  anterior atrasou de verdade (mais de 25 minutos após o horário planejado), a
  seguinte aguarda o intervalo inteiro. O descanso entre lotes é adicional e não
  é encurtado.
- Entre fluxos da mesma conta, inclusive compartilhada, o mínimo é de três
  minutos. Uma publicação com resposta incerta também ocupa esse intervalo.
  A fila usa o instante do envio enquanto não há confirmação.
- Uma tentativa temporariamente adiada mantém sua posição na fila da conta
  naquele fluxo. Mídias com falha definitiva ou envio incerto não são reenviadas.

## Retomada

A manutenção chama `ig_realign_flow_queue` a cada minuto. Em horários fixos,
consideramos perdida a janela após 15 minutos de sorteio mais três minutos de
tolerância para processamento. Em GAP, a janela vence quando passa um intervalo
inteiro após o alvo, com tolerância mínima de 18 minutos. A reserva e a
autorização final verificam a janela mesmo que a manutenção esteja atrasada.

A rotina redistribui a fila pendente em ordem, preservando IDs, mídias e
tentativas. Para horários fixos, usa os horários locais disponíveis. Para GAP,
retoma a cadência a partir da próxima ocorrência do intervalo. Preserva o atraso
sorteado sempre que compatível com a ordem e os intervalos. Uma janela já
utilizada por uma publicação do mesmo fluxo e conta não recebe outro vídeo.
A rotina processa até 100 filas por rodada. Contas indisponíveis aguardam
recuperação. Não há reenvio automático depois de iniciado o envio à Meta.

Ao adicionar uma conta a um fluxo ativo, a sincronização considera o horário
com o atraso sorteado. Se a conta entrar entre a hora base e o alvo, a regra
de entrada pula apenas o primeiro item elegível. Os demais mantêm a ordem.

Em fluxos com mídias **divididas**, a conta nova não copia a fila de outra: ela
assume parte dos vídeos que ainda não começaram, tirados do fim das filas, e
entra no segundo horário previsto. Se não houver vídeo a dividir, ela participa
a partir do ciclo seguinte (modo contínuo).

Vídeos adicionados a um fluxo ativo entram também na fila de contas que estejam
pausadas ou pedindo reconexão. Eles aguardam a conta voltar.

Um envio com resultado incerto é conferido a cada 15 minutos. A conferência para
quando o contêiner expira ou falha na Meta, ou após sete dias; o item continua
como incerto para revisão.

## Ciclos independentes

No modo contínuo, cada conta inicia seu próximo ciclo ao concluir a própria
fila. O número da campanha indica o ciclo mais avançado entre as contas.
A manutenção alterna até cinco campanhas por rodada. Cada plano tem uma
autorização de uso único, invalidada ao pausar, encerrar ou mudar a seleção.
O banco confere novamente as contas, as mídias e as filas antes de inserir os
novos itens. Um horário cancelado pelo usuário conta como ocupado para o
planejamento. Ele não entra no total de publicações.

Encerrar ou excluir uma campanha cancela também as preparações que ainda não
iniciaram o envio. Se a solicitação de publicação já saiu, a confirmação pode
chegar depois do encerramento. Em caso de dúvida, a manutenção consulta o
mesmo contêiner sem repetir a solicitação de publicação.

## Implantação e verificação

1. Aplicar as migrações em ordem, incluindo `20261214000001_flow_delivery_windows.sql`,
   `20261214000002_flow_account_cycles.sql`, `20261215000001_flow_worker_reliability.sql`,
   `20261215000002_flow_connection_recovery.sql` e `20261222000001_flow_review_fixes.sql`.
2. Publicar o backend com `instagram-publisher` atualizado e depois o frontend.
3. Verificar a manutenção e as execuções do publicador a cada minuto. Comparar
   `flow_base_at`, `scheduled_at`, `flow_dispatch_at`, `published_at` e `error_code`
   em uma conta de teste. Uma falha de exclusão que clientes antigos ocultavam
   pode fazer uma campanha ainda ativa reaparecer na lista.

Para testar sem publicar, executar `npm test -- --maxWorkers=4 src/features/instagram-publisher`
e `node scripts/test-instagram-concurrency.mjs` com Docker disponível.
