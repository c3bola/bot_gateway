# Migração de dados FortMe

## Estratégia

Não executar a migração real nesta tarefa. Preservar os dados legados em uma carga incremental PostgreSQL, convertendo identificadores Telegram em referências internas UUID sem usá-los como PK internas.

## Mapeamento principal

| MySQL legado | PostgreSQL objetivo | Transformação |
|---|---|---|
| `tb_user(id_user)` | `iam.tb_user` | Criar `UUID`; manter Telegram ID em campo externo único |
| `tb_community` | `community.tb_comunidade` | Criar UUID; manter Telegram Chat ID externo |
| `tb_bot_groups` | `community.tb_comunidade` ou bot engine | Consolidar comunidades conhecidas |
| `tb_data_user` | identidade/perfil | Consolidar por metadata em campos de usuário ou perfil |
| `tb_profile` | IAM/community profile | Transformar preferências e dados visíveis |
| `tb_elemental_category` | `gamification.tb_elemental_category` | Reaproveitar |
| `tb_elemental_sprite`, `tb_elemental_variant`, `tb_elemental_rarity` | catálogo gamification | Normalizar raridade e categoria |
| `tb_elemental_collection` | `gamification.tb_elemental_collection` | UUID do usuário; temporada externa explícita |
| `tb_elemental_season`, `tb_elemental_season_variant` | novas tabelas de temporada gamification | Preservar períodos e variantes |
| `tb_elemental_user_config` | nova configuração gamification | DM, menções e ajuda |
| `tb_elemental_cover` | novas capas gamification | Referências de arquivo Telegram e padrão |
| `tb_elemental_help_log` | novas tabelas de ajuda/agradecimento | Sender, receiver, grupo, variante e timestamp |
| `tb_duel_moves`, `tb_fortme_duels` | `gamification.tb_duel` e `tb_duel_moves` | Consolidar estado, participantes, vencedor e movimentos |
| `tb_fortme_features` | tipo/categoria FortMe | Normalizar `fortme`, `fortgirl`, `jonesyme`, `tryhard` |
| `tb_fortme_contents` | gamification FortMe content | UUID, feature, conteúdo, Telegram file ID, status |
| `tb_fortme_daily_usage` | uso diário FortMe | UUID, feature, grupo, usuário, conteúdo e mensagem |
| `tb_fortme_votes` | votos FortMe | Unique por uso + votante |
| `tb_fortme_user_stats` | gamification ranking stats | Agregar por comunidade/feature/período |
| `tb_profile` | perfil IAM/telemetria | Migrar sem duplicar identidade |

## Tipos e identificadores

- `bigint` Telegram User/Chat IDs -> `TEXT` ou `BIGINT` externos, nunca PK.
- MySQL `int` legados -> `SERIAL` ou `UUID` de acordo com a entidade consolidada.
- `timestamp`/`datetime` -> `TIMESTAMPTZ`.
- `tinyint` -> `BOOLEAN` ou `SMALLINT` com check.
- strings UTF-8 -> `TEXT`/`VARCHAR`.
- Telegram `file_id` -> `TEXT`, mantendo histórico.

## Ordem de importação

1. `iam.tb_user`
2. `community.tb_comunidade`
3. categorias, sprites, raridades e variantes
4. temporadas e relações temporada-variante
5. coleção, configuração e capas
6. features e conteúdos
7. usos e votos
8. duelos e movimentos
9. ajuda, agradecimentos e estatísticas
10. jobs e entregas assíncronas

## Integridade

- Resolver Telegram IDs duplicados antes da carga.
- Não criar órfãos: rejeitar FK ausente ou registrar no staging de pendências.
- Aplicar uniqueness em features, votos por usuário/uso e relações usuário-variante-temporada.
- Preservar tabelas legadas até conferência; não executar `DROP`.
- Usar cargas idempotentes por chave externa Telegram.

## Consultas de conferência

```sql
SELECT 'users_missing_uuid' AS check_name, COUNT(*)
FROM iam.tb_user_external x
LEFT JOIN iam.tb_user u ON u.id_user = x.fk_id_user
WHERE u.id_user IS NULL;

SELECT 'collections_orphans' AS check_name, COUNT(*)
FROM gamification.tb_elemental_collection c
LEFT JOIN iam.tb_user u ON u.id_user = c.fk_id_user
WHERE u.id_user IS NULL;

SELECT 'content_votes_duplicates' AS check_name, COUNT(*)
FROM (
  SELECT fk_daily_usage, fk_voter, COUNT(*)
  FROM gamification.tb_fortme_vote
  GROUP BY fk_daily_usage, fk_voter
  HAVING COUNT(*) > 1
) d;
```
