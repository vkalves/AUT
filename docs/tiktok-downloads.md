# Baixar mídias do TikTok

O módulo fica em `/avanca/baixar-midias`. Exige uma conta aprovada e um link HTTPS de um vídeo público que o usuário tenha autorização para baixar. Aceita links completos, links compartilhados com texto, `vm.tiktok.com`, `vt.tiktok.com` e caminhos `/t/`. Limite de 100 MiB por MP4.

## Busca exclusiva pelo TikWM

O botão **Buscar pelo TikWM** envia o link público normalizado ao TikWM, sem cookies nem credenciais da Avança. O serviço recebe o IP do navegador. Se o navegador não conseguir concluir a transferência, o Worker pode repetir a consulta ao mesmo provedor pela rota autenticada `POST /api/download-tiktok`. A Avança não consulta a página do TikTok. O arquivo pode ser entregue por um servidor de mídia indicado pelo TikWM.

A integração verifica o ID de links completos, os domínios dos arquivos, o tamanho e a estrutura do MP4. Não registre tokens ou links assinados. A disponibilidade depende do TikWM.

A versão HD tem preferência em qualquer duração, e a comum fica de reserva. A HD costuma ser 1080p em HEVC e vai para a biblioteca sem recompressão. Se um vídeo com mais de 45 segundos não puder ser copiado, o navegador usa a versão comum, para não passar do tempo limite da conversão. No download local, a HD em HEVC pode não abrir em players antigos.

## Destinos

O navegador valida o tamanho e a estrutura do MP4 antes de liberar a prévia. O download local usa o arquivo recebido. O envio ao Fluxo passa por `addMedia`, que limpa a mídia, usa o armazenamento configurado e registra o arquivo na biblioteca com categoria e pasta. Essa ação não cria nem altera agendamentos.

## Verificação

1. Rode `npm test -- src/features/media-download src/pages/MediaDownloads.test.tsx src/components/layout/AppLayout.test.tsx src/lib/integration-return.test.ts src/pages/Auth.test.tsx`. Os testes de rede simulam as respostas externas.
2. Rode `npm run build` e valide o Worker com `wrangler deploy --dry-run`. Para testar a rota completa localmente, use `wrangler dev` com os serviços de teste. O servidor Vite sozinho só atende o frontend.
3. Com uma conta de teste e um vídeo próprio com download permitido, confira um link completo e um curto. Verifique a reprodução do MP4 salvo no dispositivo e a ausência de novos registros na biblioteca.
4. Escolha categoria e pasta, envie uma vez e confirme um único registro em Modo Fluxo, sem alterações nos fluxos ativos. Confira também cancelamento, arquivo inválido e falha de armazenamento.
