# Plano de validação manual FortMe

Nenhum teste automatizado é executado por este plano.

## Comandos e aliases
- `/help` lista somente comandos de usuário disponíveis.
- `/elementais` e `/sprites` usam o mesmo fluxo.
- `/jardim` e `/garden` usam o mesmo fluxo.
- `/perfil` inclui preferências antes disponíveis em `/configsprites`.
- `/configsprites` não aparece como comando independente.
- Todos os aliases e argumentos são enviados à FNBR API sem cálculo no Gateway.

## Contextos
- Validar privado e cada tipo de grupo/supergrupo.
- Validar `/guardioes`, `/diario`, `/agradecer` e `/x1` em grupo.
- Validar resposta a mensagem e menção inline em `/x1`.
- Validar menção `@username` quando o Telegram não fornece usuário.
- Validar usuário sem username e nome de exibição vazio.

## Integração API
- Validar timeout, HTTP 400/401/404/409/422/502/504.
- Validar ausência de token, token inválido e token ausente.
- Validar correlação e logs estruturados.
- Validar não exposição de detalhes internos ao usuário.

## Callbacks
- Validar todos os prefixos `el_*`, `fortme_*`, `fortgirl_*`, `jonesyme_*` e `x1_*`.
- Duplicar callbacks e confirmar idempotência.
- Confirmar que callbacks não contêm regras de negócio.
- Validar participante fora do duelo e duas escolhas pelo mesmo usuário.

## Fluxo assíncrono
- Executar `/colecao` e confirmar resposta `processing`.
- Confirmar mensagem temporária com texto informado pela API.
- Confirmar registro da correlação job/bot/chat/user/IDs.
- Enviar entrega duplicada e confirmar único envio.
- Confirmar exclusão da temporária antes da imagem/documento.
- Confirmar entrega na conversa original.
- Validar job desconhecido, bot indisponível, chat inválido e arquivo indisponível.
- Confirmar confirmação de entrega à API.
- Validar retry após falha temporária e ausência de duplicação.

## Funcionalidades legadas
- `/sprite`, `/faltam`, `/estatisticas`, `/jardim`, `/addcapa`, `/agradecer`, `/comparar`, `/ajuda`, `/guardioes`, `/diario`.
- Rankings: X1, FortMe, FortGirl, JonesyMe e Try Hard.
- Votação em FortMe/FortGirl/JonesyMe.
- `/tryhardme`, `/x1` e `/x1stats`.
- `/elementais`: lista, galeria, sprite, marcação e atualização de mosaico.

## Refatoração
- Abrir `/colecao` confirma que o handler está isolado no módulo de comandos.
- Selecionar callbacks e confirmar que o registro continua dividido por famílias `el`, `fortme`, `fortgirl`, `jonesyme` e `x1`.
- Confirmar que falhas HTTP usam a apresentação centralizada sem mostrar detalhes internos.
- Confirmar que uma resposta textual, foto ou documento chega ao Telegram pelo utilitário compartilhado.
- Confirmar que `/sprites` continua como alias de `/elementais` e `/garden` como alias de `/jardim`.
- Confirmar que o registro da entrega continua obtendo o bot pelo `BotRegistry`.
