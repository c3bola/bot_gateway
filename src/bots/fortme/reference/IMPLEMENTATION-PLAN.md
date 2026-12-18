# Plano técnico FortMe

## Inventário

- 21 comandos de usuário são registrados, incluindo os aliases `sprites` e `garden`.
- `/configsprites` não é registrado; as opções passam por `/perfil`.
- Handlers administrativos e comandos de gestão não são registrados.

## Dados

- Reaproveitar IAM, community, gamification e bot_engine.
- Adicionar tabelas incrementais FortMe para features, conteúdo, uso diário, votos, temporadas, configuração, capas, ajuda, agradecimentos e jobs assíncronos.
- Não executar carga nem destruir dados existentes.

## OpenAPI

- Reutilizar `/contents` para catálogo administrável.
- Criar domínio aditivo `fortme` para comandos, callbacks e jobs.
- Não alterar o contrato principal existente.

## Gateway

- Um único `FNBR` HTTP client reutiliza timeout, bearer token, correlation ID e logs.
- Um único entrypoint FortMe registra comandos e callbacks no Telegraf.
- `BotRegistry` localiza o bot para entregas internas.
- A entrega assíncrona usa Fastify, autenticação compartilhada e idempotência Redis.
- Nenhum cálculo de domínio permanece no Gateway.
