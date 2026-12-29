# Resultado dos vídeos no fluxo

## Repetir mais os que dão resultado

Opção de um fluxo em repetição, desligada por padrão. Liga-se ao criar o fluxo ou em Editar →
Vídeos. No primeiro ciclo todos os vídeos saem; a partir do seguinte:

- Campeão (views por post 1,5 vez acima do vídeo do meio, até um quarto dos vídeos): sai em
  todos os ciclos.
- Normal: sai em um ciclo sim, outro não.
- Fraco (metade ou menos do vídeo do meio): para de sair. Nunca mais da metade dos vídeos, e
  sempre sobram pelo menos 5.

Um vídeo só é julgado depois de 5 posts com resultado, e a comparação só vale com 4 vídeos
julgados ou mais. As views de cada post são comparadas com o normal da conta em que ele saiu,
para uma conta grande não fazer um vídeo parecer campeão. A pessoa pode mudar cada vídeo:
Automático, Sair mais, Normal ou Não repetir.

O robô lê os resultados das contas desses fluxos uma vez por dia, três contas por minuto.

## Usar os melhores horários

No passo do ritmo, o botão sugere os horários do dia em que os posts das contas escolhidas
tiveram mais views. Sem posts suficientes, ele diz isso e não muda nada.

- `flow-favor.ts` e `best-hours.ts`: as regras.
- `20270101000005_flow_results.sql`: `ig_flow_results`, `ig_results_due`, `ig_best_hours`.
- Ações `flow_results` e `best_hours`.
