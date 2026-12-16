# Baixar mídias do TikTok

O módulo fica em `/avanca/baixar-midias`. Exige uma conta aprovada e um link HTTPS de um vídeo público que o usuário tenha autorização para baixar. Aceita links completos, links compartilhados com texto, `vm.tiktok.com`, `vt.tiktok.com` e caminhos `/t/`. Limite de 100 MiB por MP4.

## Referências no GitHub

- [n0l3r/tiktok-downloader — servidor web](https://github.com/n0l3r/tiktok-downloader/blob/1eb1274e487a69c15e02a0431d37c6ac2caa1683/web-server/server.js) (MIT). Referência para o fluxo de uma URL por vez e transferência do vídeo ao navegador.
- [yt-dlp — extrator do TikTok](https://github.com/yt-dlp/yt-dlp/blob/484e9d210aa1133f5dd59c27276526089cdf71c2/yt_dlp/extractor/tiktok.py) (Unlicense). Base para interpretar o JSON público da página e localizar os endereços de mídia.

A adaptação em TypeScript roda no Worker da Cloudflare, com consulta direta ao TikTok por padrão. O navegador envia o link ao endpoint de mesma origem `POST /api/download-tiktok`. O Worker confere a sessão em `app-admin`, restringe os redirecionamentos e envia o vídeo em fluxo contínuo. A credencial da Avança fica restrita à verificação de acesso. Não registre tokens, links assinados ou o texto compartilhado nos logs.

A estrutura pública da página pode mudar. Se o TikTok exigir login, verificação adicional, restringir o download ou limitar requisições, o módulo pode recusar o link. Vídeos privados, transmissões e carrosséis de fotos estão fora do escopo.

O campo `author.downloadSetting` representa uma configuração do perfil. Há [exemplos públicos](https://github.com/dmtrung14/tiktok-techjam24-factcheck/blob/8b6883679c088cb2e2815bc5f9c98772b2d8f0f2/backend/data/sample.json) em que o valor 3 aparece junto com um endereço de download. O módulo verifica as restrições do vídeo antes de usar `video.downloadAddr` ou `video.download.url`. Na ausência de uma restrição explícita, também tenta os endereços públicos em `playAddr` e `bitrateInfo[].PlayAddr.UrlList` do mesmo vídeo. O Worker verifica cada domínio, limita a busca a seis endereços distintos e interrompe as tentativas se o TikTok responder com HTTP 429.

## Busca alternativa

Se a consulta direta falhar por falta de dados ou entrega do arquivo, o botão **Tentar pelo TikWM** permite uma consulta externa. Somente após o clique, o navegador envia o link público normalizado ao TikWM, sem cookies ou credenciais da Avança. O serviço externo recebe também o IP do navegador. Se o navegador não conseguir concluir a busca, o Worker pode repetir a consulta. O módulo verifica o ID de links completos, os domínios dos arquivos, o tamanho e a estrutura do MP4. A disponibilidade do serviço pode variar.

Também é possível abrir um MP4 local. A leitura e a validação são locais. Só há envio ao armazenamento quando o usuário escolhe **Enviar ao Fluxo**.

## Destinos

O navegador valida o tamanho e a estrutura do MP4 antes de liberar a prévia. O download local usa o arquivo recebido. O envio ao Fluxo passa por `addMedia`, que limpa a mídia, usa o armazenamento configurado e registra o arquivo na biblioteca com categoria e pasta. Essa ação não cria nem altera agendamentos.

## Verificação

1. Rode `npm test -- src/features/media-download src/pages/MediaDownloads.test.tsx src/components/layout/AppLayout.test.tsx src/lib/integration-return.test.ts src/pages/Auth.test.tsx`. Os testes de rede simulam as respostas externas.
2. Rode `npm run build` e valide o Worker com `wrangler deploy --dry-run`. Para testar a rota completa localmente, use `wrangler dev` com os serviços de teste. O servidor Vite sozinho só atende o frontend.
3. Com uma conta de teste e um vídeo próprio com download permitido, confira um link completo e um curto. Verifique a reprodução do MP4 salvo no dispositivo e a ausência de novos registros na biblioteca.
4. Escolha categoria e pasta, envie uma vez e confirme um único registro em Modo Fluxo, sem alterações nos fluxos ativos. Confira também cancelamento, arquivo inválido e falha de armazenamento.
