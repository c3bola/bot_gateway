# FortMe no gateway

O módulo é só interface: encaminha o contexto do Telegram para a `fnbr-api` e mostra o que ela responde. Coleção, rankings, duelos, votos, textos e botões são decididos em `fnbr-api/src/src/modules/fortme/`.

| Arquivo | Responsabilidade |
|---|---|
| `fortme.entry.ts` | Usa o `api-bot.ts` e encerra os duelos vencidos, a cada minuto |
| `api-bot.ts` | Liga comandos e botões à API; o FortCards usa o mesmo, com o caminho `/fortcards-bot` |
| `fortme.handlers.ts` | Envia comandos e callbacks à API, mostra a espera das imagens e envia a foto de `/addelemental` |
| `telegram.context.ts` | Monta o contexto (pessoa, chat, mensagem respondida) |
| `telegram.response.ts` | Transforma a resposta da API em envio, edição ou aviso |
| `telegram.sender.ts` | Envio, edição e remoção, incluindo mensagens visíveis só para uma pessoa no grupo |
| `fortme.delivery.ts` | Recebe as imagens do image-worker e as entrega |
| `fortme.jobs.ts` | Guarda no Redis o tópico e o ID da mensagem de espera |
| `api.types.ts` | Formatos da API, escritos à mão: mantenha em dia com o domínio `fortme` do OpenAPI |

Um comando novo não exige mudança aqui: a API conhece os gatilhos e apelidos, e responde 404 para o que não existe.

## Imagens

1. A API responde `processing` com um `jobId` e o texto de espera. O gateway publica a espera e informa o ID dela em `/fortme/internal/jobs/{jobId}/temporary-message`. Se a imagem já tiver saído, a API manda descartar a espera.
2. O image-worker envia a imagem para `/internal/fortme/delivery` (multipart `metadata` + `file`). Uma falha definitiva chega como JSON com `status: "failed"`, e a espera vira um aviso de erro.
3. O gateway reserva o `jobId` no Redis, envia a foto, apaga a espera e devolve o `file_id` em `/fortme/internal/jobs/{jobId}/delivery-result`. Nos próximos pedidos a API usa esse `file_id`.

Respostas da entrega: `422` quando o Telegram recusou de vez (o worker desiste), `409` quando a mesma entrega está em andamento, e `5xx` para o worker tentar de novo. Se a foto saiu mas a API não confirmou, a repetição só refaz a confirmação, sem enviar outra foto.

`reference/` guarda a auditoria do bot antigo.
