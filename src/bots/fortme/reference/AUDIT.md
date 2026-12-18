# Auditoria do FortMe legado

## Fontes analisadas

- `src/commands/userCommands.js`
- Manifestos `user` dos módulos `system`, `skin`, `x1`, `ranking` e `elementais`
- Handlers dos módulos e seus bancos, serviços e callbacks

## Inventário de comandos de usuário

| Comando | Aliases | Contexto | Argumentos | Comportamento legado |
|---|---|---|---|---|
| `/help` | - | privado/grupo | nenhum | Lista os comandos de usuário e administrativos |
| `/elementais` | `/sprites` | privado/grupo | nenhum | Abre navegação interativa por lista, galeria ou sprite |
| `/sprite` | - | privado/grupo | nome do elemental | Busca ficha, raridade, probabilidade e variações |
| `/colecao` | - | privado/grupo | nenhum | Gera mosaico/card da coleção |
| `/faltam` | - | privado/grupo | nenhum | Lista elementos ainda não obtidos |
| `/estatisticas` | - | privado/grupo | nenhum | Exibe progresso geral por categoria |
| `/perfil` | - | privado/grupo | nenhum | Resume conta e progresso; incorpora painel de `/configsprites` |
| `/configsprites` | - | privado/grupo | nenhum | Não será registrado como comando independente; seu painel fica em `/perfil` |
| `/guardioes` | - | grupos | nenhum | Ranking dos usuários que mais ajudaram |
| `/diario` | - | grupos | nenhum | Histórico recente da comunidade |
| `/agradecer` | - | grupos, em resposta | opcional | Registra agradecimento ao usuário da mensagem respondida |
| `/ajuda` | - | privado/grupo | nome/categoria | Localiza ajudantes para um elemental específico |
| `/comparar` | - | privado/grupo | `@username` ou resposta | Compara coleções |
| `/addcapa` | - | privado/grupo | foto ou seleção | Seleciona capa global ou permite capa personalizada para assinante |
| `/jardim` | `/garden` | privado/grupo | nenhum | Exibe temporada, domínio, ajudas e medalhas |
| `/fortme` | - | privado/grupo | nenhum | Conteúdo aleatório diário; em grupos usa votação |
| `/fortgirl` | - | privado/grupo | nenhum | Conteúdo de FortGirl; uso diário e votação |
| `/jonesyme` | - | privado/grupo | nenhum | Conteúdo Jonesy; uso diário e votação |
| `/tryhardme` | - | privado/grupo | nenhum | Conteúdo diário Try Hard/Embanaado |
| `/x1` | - | grupos, preferencialmente resposta | resposta ou menção inline | Inicia duelo; apoio a ataques, defesa e fuga |
| `/x1stats` | - | privado/grupo | nenhum | Estatísticas e rankings de duelos |
| `/ranking` | - | privado/grupo | modalidade opcional | Rankings por X1, FortMe, FortGirl, Jonesy ou Try Hard |

Comandos administrativos do legado são excluídos: `addAdmin`, `rmAdmin`, `config`, `broadcast`, `list`, `listAdmins`, `listconfig`, `manageGroups`, `manager`, `register`, `rm`, `sendrank`, `registerTryhardImage`, `configElemental`, `configElementalTemporada`, `configElementalSprite`, `addtemporada`, `buildcards`, `addelemental`, `addcapaglobal`, `setui`, e equivalentes de gerenciamento de conteúdo.

## Callbacks e fluxos observados

### Elementais
- `el_mode_list`, `el_mode_gal`, `el_mode_spr`: selecionam o modo de navegação.
- `el_cat_*`, `el_back_cat`, `el_chk_*`, `el_dom_*`, `el_var_*`, `el_toggle_*`: seleção/listagem e marcação.
- `el_galcat_*`, `el_gal_*`, `el_galtog_*`, `el_galdom_*`: navegação da galeria.
- `el_sp_*`, `el_stog_*`, `el_sdom_*`, `el_supd_*`: navegação por sprite.
- `el_spvar_*`, `el_back_spr_*`: ficha e variações.
- `el_stats`, `el_perfil`, `el_config`, `el_cfg_*`: estatísticas, perfil e preferências.
- `el_cnav_*`, `el_cset_*`, `el_cdef_*`, `el_close`: seleção e administração de capas.
- `el_agr_*`: fluxo de agradecimento por categoria, variante e confirmação.
- `el_hlp*`: seleção de sprite/variação e confirmação de ajuda.
- `el_updatemosaic`, `el_ignoraremosaic`: atualização da coleção.

### Conteúdo e votação
- `fortme_(heart|hat)_<id_alvo>`
- `fortgirl_(heart|hat)_<id_alvo>`
- `jonesyme_(heart|hat)_<id_alvo>`

### Duelos
- `x1_<attack|defend|flee>_<duelKey>` registra a ação dos dois participantes.
- A API deve validar participantes, estado do duelo, duplicidade e expiração.

## Contextos e restrições
- DMs são permitidas para comandos individuais; grupos são usados por rankings, diário, guardiões, X1 e agradecimentos.
- `/guardioes`, `/diario` e agradecimentos exigem contexto de grupo.
- `/x1` preserva resposta à mensagem do oponente ou menção inline; nomes `@username` não fornecem ID confiável no legado.
- `/agradecer` só atua com resposta válida.
- `/colecao` exige entrega assíncrona por imagem.
- Mensagens efêmeras em grupos são usadas pelo legado; o Gateway deve aceitar retornos textuais da API e editar/excluir temporários conforme suportado pelo Telegram.
- O Gateway não calcula coleção, ranking, votação, duelo, agradecimento, sorte, temporada ou ajuda.

## Dependências assíncronas
- `/colecao` inicia processamento na FNBR API e recebe `processing`.
- A API retorna uma mensagem temporária e o Gateway registra `jobId`, bot, chat, usuários e IDs de mensagem com a API.
- A API posteriormente chama o Gateway em `/internal/fortme/delivery`.
- O Gateway exclui a mensagem temporária, entrega foto/documento e confirma o resultado à API.
