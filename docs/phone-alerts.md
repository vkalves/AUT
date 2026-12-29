# Avisos no celular

Liga-se em Configurações → Avisos no celular, em cada aparelho. No iPhone é preciso antes
adicionar o site à Tela de Início (iOS 16.4 ou mais novo). Sair da conta desliga o aparelho.

## O que avisa

- Conta que precisa ser reconectada, perdeu a permissão ou saiu do ar no Instagram.
- Conta que o Instagram começou a restringir. O mesmo bloqueio avisa uma vez só; só avisa
  de novo se a conta voltar a postar e for restringida outra vez.
- Pedido para entrar num fluxo da pessoa.

Problemas de antes de ligar o aparelho não geram aviso, nem os de contas pausadas ou de
quem está sem acesso ao site. O que é novo vai junto, num aviso só, com pelo menos 10
minutos entre um e outro. Uma conta que cai e volta só avisa de novo depois de 3 horas. Um
aviso que nenhum aparelho recebeu é tentado de novo.

As contas restringidas também aparecem em Alertas de contas.

## Resumo do dia

À noite chega um aviso com o que saiu no dia, o que falhou, o que ficou sem confirmação e
quantas contas estão paradas. Vem ligado, às 21h; em Configurações → Avisos no celular dá para
mudar a hora (17h às 23h) ou desligar. O dia é o do fuso do aparelho. Vai uma vez por dia, e não vai se
nada aconteceu.

## Como funciona

Web Push, sem serviço contratado. O navegador dá um endereço ao site e a entrega é feita
por Google, Apple, Mozilla ou Microsoft, que não conseguem ler o texto: ele é cifrado para o
aparelho (RFC 8291) e assinado pelo site (RFC 8292). A chave do site é criada no primeiro
uso e fica no cofre do banco, com o nome `avanca_push_key`. Se ela for apagada, cada pessoa
precisa ligar os avisos de novo.

- `supabase/functions/_shared/web-push.ts`: cifra, assina e envia. Só aceita endereços dos
  quatro serviços acima.
- `supabase/functions/instagram-monitor/phone-alerts.ts`: escolhe o texto e envia. A tarefa
  `phone_alerts` roda a cada minuto, separada da publicação; uma falha nela não conta como
  falha do robô.
- `20270101000004_phone_alerts.sql`: aparelhos, o que já foi avisado e
  `ig_publisher_connections.restricted_at`, o começo do bloqueio.
- `20270101000006_day_summary.sql`: a hora escolhida e o último dia avisado.
- `public/sw-push.js`: mostra o aviso e abre a tela certa. Não intercepta nem guarda páginas.
