# Integração aditiva FortMe OpenAPI

O contrato FortMe é aditivo e não modifica nenhum arquivo OpenAPI existente.

## Arquivos novos

- `openapi/domains/fortme/index.yaml`
- `openapi/domains/fortme/paths/operations.yaml`
- `openapi/domains/fortme/schemas/fortme.yaml`

Ao incorporar ao contrato principal:

1. Adicionar a tag `fortme` ao array `tags` de `openapi/index.yaml`.
2. Adicionar referências do domínio FortMe aos agregadores existentes `domains/all-paths.yaml` e `domains/all-schemas.yaml`.
3. Não copiar ou sobrescrever contratos existentes.

## Reutilização avaliada

- `/contents` pode listar e administrar o catálogo base de skins/elementais.
- `/analytics/players/compare` pode ser reutilizado apenas como agregado de replay onde a semântica representar comparação analítica; não substitui a comparação de coleção FortMe.
- `/auth/telegram` pode servir autenticação administrativa, mas não identifica o usuário interno por Telegram em handlers bot; o contexto FortMe resolve isso na API.
- Os contratos existentes não cobrem comandos FortMe, callbacks, duelos, votos, jardim, ajudas ou jobs assíncronos.

## Geração

Exemplo modular sem sobrescrever artefatos:

```bash
npx redocly bundle openapi/index.yaml -o /tmp/fortme-openapi.yaml
openapi-generator-cli generate \
  -i /tmp/fortme-openapi.yaml \
  -g spring \
  -o /tmp/fortme-generated \
  --additional-properties=delegatePattern=true
```

No Delegate Pattern, os novos controllers devem delegar regras de negócio aos serviços da FNBR API. Não gerar ou editar artefatos existentes manualmente. Validar o contrato com Redocly antes da geração.
