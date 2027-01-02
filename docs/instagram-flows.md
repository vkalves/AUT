# Fluxos do Instagram

A dashboard principal (`/`) contém os indicadores, ranking e próxima publicação. `/instagram` abre em Fluxos; as abas de contas, postagem individual, fila e alertas permanecem disponíveis.

## Comportamento

- Quem recebe um convite e autoriza contas acompanha o fluxo original na seção **Fluxos compartilhados comigo**. O acompanhamento mostra estado do fluxo, totais, próximo horário previsto e até 20 publicações/agendamentos por conta, com atualização a cada 30 segundos. Cada participante vê somente as próprias contas autorizadas. Retirar acesso remove o acompanhamento. O novo endpoint `shared_flow_progress` exige a publicação da função `instagram-publisher`; não requer migração de banco.

- Biblioteca privada por usuário: pastas, Reels/posts e Stories, seleção em lote, prévia e legendas individuais.
- Legenda padrão, coleção de legendas salvas e variações editáveis (reorganização do texto, sem serviço de IA externo).
- Todas as contas recebem tudo, ou as mídias são divididas sem repetição (inclusive quando uma conta entra depois). Embaralhamento independente por conta no primeiro modo.
- Espaçamento por conta: no modo GAP, o intervalo configurado continua valendo; no modo de horários fixos, cada publicação usa o próximo horário diário da lista no fuso IANA gravado no fluxo. Os horários precisam ter pelo menos três minutos entre si, inclusive na virada do dia. A fila também mantém um piso de três minutos entre confirmações reais. Atrasos do worker ou da Meta podem fazer uma publicação sair depois do horário previsto. O piso de três minutos também vale entre fluxos diferentes na mesma conta. Consulte [os critérios de agendamento e retomada](gap-account-delay.md).
- Formato automático: foto vira Feed, vídeo vira Reel. Capa opcional somente em Reels; Stories não recebem legenda/capa.
- Publicar agora entra na fila para o próximo ciclo; o início usa o fuso escolhido para horários fixos e o fuso do navegador para GAP. A cron existente verifica a fila a cada minuto. Sem teto de 500 publicações por fluxo; a preparação usa lotes e a fila preserva o intervalo de cada conta.
- A transação `ig_create_flow` cria fluxo e jobs juntos, verifica contas e biblioteca e permite repetir o mesmo ID sem duplicar o lote.
- Em loop, o ciclo avança por conta. Uma conta indisponível mantém os vídeos na ordem original e retoma nos próximos horários disponíveis. Contas podem entrar depois (ver `flow-account-entry.md`), e o fluxo pode ser editado sem recriar (ver `flow-editing.md`).
- A criação e a sincronização em Reels Teste exigem mais de 200 seguidores no registro mais recente de cada conta nova.
- Cancelar pendentes não interrompe um envio que já começou. Falhas e resultados incertos continuam visíveis na fila.

## Importar Reel por link

O botão **Importar Reel por link** abre um campo para uma URL pública de Reel do Instagram. Ao adicionar, o link entra na mesma fila de arquivos. O servidor baixa o vídeo, o navegador aplica a limpeza de metadados existente e somente o arquivo limpo é enviado ao armazenamento e registrado na biblioteca, na pasta selecionada. Importar não publica o vídeo no Instagram nem cria uma campanha.

A importação aceita Reels públicos de perfis não conectados ao site. Não usa senha, cookies de conta ou credenciais da Meta do cliente. Conteúdo privado, restrito, removido, indisponível ou acima de 100 MB gera erro por item, sem interromper os próximos. A consulta usa a resposta pública do site do Instagram e pode parar de funcionar se o Instagram mudar seus endpoints ou limitar o acesso; o envio de arquivo continua disponível. Links copiados com parâmetros de rastreamento são normalizados.

O endpoint `instagram-reel-import` exige JWT válido e conta aprovada. URLs de entrada ficam restritas ao formato de Reel nos domínios do Instagram; arquivos e redirecionamentos só podem vir por HTTPS dos CDNs da Meta. O download tem limite de tamanho e tempo, não retorna URLs de CDN ou dados de sessão ao navegador e não salva o original. Publicar a função antes da interface, mantendo a validação interna de autenticação e `verify_jwt = false`.

## Dashboard

Os fluxos ativos e pausados aparecem só no Modo Fluxo. O Dashboard fala de fluxo apenas quando não há nenhum ativo nem pausado, e leva a criar um.

- Publicadas, falhas, o que ainda sai hoje e as próximas rodadas vêm de `ig_dashboard_activity` (ação `dashboard_activity`), no fuso das configurações. As listas da tela só trazem as primeiras linhas e não servem para contar.
- As próximas rodadas e o "ainda hoje" ignoram fluxos pausados e contas pausadas ou a reconectar.
- "Publicados hoje" conta os Reels no Instagram, inclusive os feitos fora do site. "Publicações pelo site" conta só os envios daqui.

## Saúde do fluxo

Em **Campanhas**, cada fluxo ativo ou pausado mostra se está tudo certo, quantas contas estão prontas, a última rodada, a próxima postagem e o total das últimas 24 horas.

- A situação de cada conta vem de `ig_flow_health` (ação `flow_health`) e segue `ig_flow_destination_ready`, a regra que o robô usa antes de postar.
- Uma conta aparece como atrasada quando passa 45 minutos do horário seguinte ao da última postagem dela (somando o descanso entre lotes).
- De contas compartilhadas por outras pessoas, o dono do fluxo vê só se podem postar, nunca o motivo.
- A ação só faz leitura e é repetida a cada 60 segundos enquanto a tela está aberta.

## Pastas de mídias

A biblioteca mostra as pastas com capa, nome e quantidade. Clicar abre a pasta, e o que for enviado entra nela. Passando de duas linhas, o restante aparece em **Ver todas**.

- **Mover:** arraste uma mídia (ou a seleção inteira) para a pasta, ou use **Mover para**, que também cria uma pasta nova. O envio é em grupos de 100. Arquivos do computador podem ser soltos direto em cima de uma pasta.
- **Renomear e excluir** ficam no menu de cada pasta e esperam os envios terminarem. Excluir não apaga mídias: elas vão para **Sem pasta**.
- A lista junta as pastas salvas com as que só existem nas mídias, como as que vêm de uma biblioteca importada.
- A quantidade segue o que a tela lista. Stories, e fotos no modo Reels Teste, contam como ocultas.

`ig_replace_media_folder` (ação `replace_media_folder`) faz a troca numa transação só: mídias, lista, legendas da pasta e as legendas por pasta dos fluxos já criados, que são guardadas pelo nome. Sem isso, os próximos vídeos de uma pasta renomeada sairiam sem a legenda sorteada. Ao excluir, os fluxos não mudam; a janela avisa quando um fluxo em loop usa as legendas da pasta.

As preferências são gravadas por campo, para uma aba aberta há mais tempo não desfazer pastas criadas em outra. A migração e a função precisam estar publicadas para renomear e excluir; criar e mover não dependem delas.

## Limpeza e armazenamento

Na biblioteca do Modo Fluxo, selecione mídias individualmente ou use **Selecionar todas** na pasta aberta e clique em **Excluir selecionadas**. A confirmação informa quantos arquivos serão removidos permanentemente. A exclusão verifica cada item e preserva mídias em uso em fluxos, postagens ou rascunhos. Falhas não interrompem o restante do lote; os itens que não foram excluídos permanecem na biblioteca e selecionados para tentar novamente. O botão **Limpar seleção** apenas desmarca os itens.

A exclusão é feita em lotes de 25 (`deleteMediaBatch`), até três ao mesmo tempo. Cada lote verifica o uso, apaga os arquivos e depois os registros com uma chamada por etapa, em vez de sete chamadas por mídia. Se a verificação de um lote falhar, nada daquele lote é apagado. **Remover repetidos** usa o mesmo caminho.

A biblioteca recebe arquivos por seleção múltipla ou arrastar e soltar. É possível adicionar outras mídias enquanto a fila está trabalhando, sem esperar terminar a seleção anterior. Cada mídia conserva a pasta e o tipo escolhidos ao entrar na fila. A limpeza e o envio avançam um arquivo por vez, em ordem de entrada; uma falha fica visível e não impede os próximos arquivos. A lista mostra os arquivos aguardando, em processamento e concluídos. Mantenha a tela aberta para acompanhar a fila; ela não é persistida após recarregar a página.

`uploadMedia` sempre chama a limpeza antes de Storage, inclusive para capas e para o compositor individual. Fotos são decodificadas, orientadas e reconstruídas em JPEG; vídeos são recodificados com FFmpeg, sem tags, capítulos e faixas auxiliares, seguidos de uma segunda limpeza estrutural. O arquivo recebe nome neutro e data zero. Se o processamento falhar, o original não é enviado. Formato, codec e dimensões necessários à reprodução continuam presentes.

O limite do Instagram é de 100 MB por arquivo; os limites anteriores do X continuam iguais. O processamento acontece no dispositivo e pode falhar por memória/tempo em arquivos grandes. Links externos no compositor individual não passam por upload e, portanto, não recebem essa limpeza.

Após publicação confirmada, a rotina retira da biblioteca os arquivos sem referências pendentes, falhas, envios incertos ou rascunhos ativos. A marcação usa o mesmo bloqueio por usuário da criação de fluxos para evitar reutilização durante a exclusão. A exclusão física é repetida a cada ciclo se Storage falhar.

## Sons

O controle de volume no cabeçalho funciona em toda a aplicação. Há sons diferentes para confirmação de agendamento e publicação confirmada pela Meta. Não se toca som para histórico antigo, falhas ou resultado incerto. O navegador precisa estar aberto e ter recebido uma interação para liberar áudio. A preferência de silêncio é local ao dispositivo.

## Verificação e implantação

- Testes de modelo, formulário, limpeza, upload e transições sonoras ficam em `src/features/instagram-publisher` e `src/features/x`.
- `supabase/tests/instagram_flows.sql` verifica transação, idempotência, retenção e RLS com fixtures revertidas por rollback; não chama a Meta nem remove objetos reais de Storage.
- A migração `20261104114149_instagram_flows.sql` foi aplicada ao projeto Organizafy e a função `instagram-publisher` foi publicada com os mesmos controles JWT/secret do worker existentes.
- A prévia de interface usa somente dados fictícios; nenhum post foi enviado como teste.

### Capacidade e concorrência

O total de publicações de um fluxo não tem mais o teto de 500. A biblioteca e as
reservas são paginadas; a geração usa um iterador e envia até 200 tarefas por
requisição ao banco. Os lotes ficam numa tabela privada e a transação final só
libera o fluxo completo. Uma falha na preparação não cria uma fila parcial.
Lotes abandonados expiram após 24 horas.

O worker executa até oito tarefas em paralelo entre contas, com orçamento de
55 segundos para iniciar trabalho e até 600 tentativas por chamada do cron. O
índice único parcial permite apenas uma tarefa `processing` por conta, inclusive
com chamadas sobrepostas. A aquisição bloqueia também a conexão da conta com
`SKIP LOCKED`. O intervalo e o descanso de cada fluxo continuam valendo.

Há um segundo disparo por minuto para um robô extra, que só publica os envios
dos logins listados em `avanca_dedicated_robots` (pelo SHA-256 do e-mail em
minúsculas, porque o repositório é público). Ele não faz manutenção nem monitor.
Para desligar, remova a linha na migração e apague-a do banco, ou retire o alvo
`avanca-lambda-worker-dedicated` da regra do EventBridge.

Quando a Meta recusa a conta (restrita, bloqueada por política, suspeita de spam ou
fora do alcance do token), o vídeo continua na fila e só essa conta espera 1 hora
por nova tentativa. O código 4 sem o subcódigo 2207051 é o limite do aplicativo e
faz esperar todas as contas dele. Um vídeo que a Meta não conseguiu processar é
enviado mais uma vez antes de ser marcado como falha.

O token do login do Instagram vale 60 dias. A manutenção renova os que estão nos
últimos 30 dias e tenta de novo no dia seguinte quando a Meta recusa.

A aquisição escolhe primeiro o vídeo que a Meta já recebeu e só depois prepara
um novo, para a preparação não ocupar o lugar das publicações quando há muitas
contas na fila.

Falhas temporárias antes da publicação voltam à fila com espera exponencial e
variação aleatória. Uma interrupção antes de `publish_started` é recuperável;
após essa marca, o resultado fica `uncertain` para impedir republicação automática.
A operação que cruza essa marca é atômica e só pode ter sucesso uma vez.

Validação de concorrência: PostgreSQL 17 local com 20.000 tarefas, 200 contas,
32 clientes simultâneos e 64 chamadas de aquisição, sem contas com duas tarefas
em processamento. É um teste do banco; não mede a capacidade da API da Meta.
A vazão real depende da infraestrutura, do processamento dos vídeos e dos
limites da Meta. A remoção do teto de produto não elimina esses limites físicos.
