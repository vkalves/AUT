# Novo Reel e Novo Story em muitas contas

- Um vídeo sai no mesmo horário em todas as contas escolhidas. O intervalo da tela é entre os vídeos, não entre as contas. O Story não usa intervalo.
- O servidor recusa horário que já passou. Cada post vai com o horário marcado ou, se ele já passou durante o envio, com o próximo possível. Um horário passado escolhido na tela é recusado antes de enviar a mídia.
- Conta desconectada aparece na lista sem poder ser marcada. Se ela cair no meio do envio, só os posts dela ficam de fora.
- `sendPosts` (`src/features/agonia/send-posts.ts`) manda três posts por vez. O que não foi agendado fica num aviso com o motivo, e "Tentar de novo" envia só isso, com os mesmos ids. O servidor não aceita o mesmo id duas vezes, então nenhum post se repete.
- **Publicações → Falharam** tem consulta própria (`listFailedPosts`, índice `ig_jobs_owner_failed`). Na lista geral, as falhas sumiam atrás dos milhares de cancelados mais recentes.
