/**
 * Tipos públicos do módulo `stw-alerts` (alertas de missão do Salve o Mundo).
 *
 * Três "formas" de dado passam por aqui, da mais crua à mais pronta para uso:
 *
 *   1. `WorldInfo`      → resposta da Epic (`world/info`, ~2,5 MB). Só os campos que lemos.
 *   2. `CompactWorld`   → formato enxuto que o servidor devolve ao site (~78 KB). É o "contrato de rede".
 *   3. `AlertsSnapshot` → o que a interface usa: regiões já com nome, alertas validados.
 *
 * Nada neste arquivo depende de React, de i18n nem de rede.
 */

// ---------------------------------------------------------------------------------------------------------------------
// 1. Entrada crua da Epic (parcial e propositalmente frouxa: a Epic muda o formato sem avisar)
// ---------------------------------------------------------------------------------------------------------------------

/** Item de recompensa como a Epic manda. */
export interface EpicRewardItem {
  /** Ex.: `AccountResource:currency_mtxswap`, `Worker:workerbasic_sr_t01`. */
  itemType?: unknown;
  quantity?: unknown;
  attributes?: { desired_level?: unknown } | null;
}

/** Um alerta dentro de `missionAlerts[].availableMissionAlerts`. */
export interface EpicMissionAlert {
  missionAlertGuid?: unknown;
  /** Ex.: `Storm_MinibossActive`, `MegaAlertCategory_MinibossF`. */
  categoryName?: unknown;
  /** Índice da "casa" do mapa; liga o alerta à missão em `missions[].availableMissions`. */
  tileIndex?: unknown;
  /** Data ISO em que o alerta some. */
  availableUntil?: unknown;
  missionAlertRewards?: { items?: EpicRewardItem[] } | null;
}

/** Subconjunto de `world/info` usado pelo módulo. */
export interface WorldInfo {
  theaters?: Array<{
    uniqueId?: unknown;
    displayName?: unknown;
    bIsTestTheater?: unknown;
    bHideLikeTestTheater?: unknown;
  }>;
  missions?: Array<{
    theaterId?: unknown;
    availableMissions?: Array<{ tileIndex?: unknown; missionGenerator?: unknown }>;
  }>;
  missionAlerts?: Array<{
    theaterId?: unknown;
    availableMissionAlerts?: EpicMissionAlert[];
  }>;
}

// ---------------------------------------------------------------------------------------------------------------------
// 2. Formato de rede (servidor → site)
// ---------------------------------------------------------------------------------------------------------------------

/** Recompensa em formato enxuto. `level` só existe quando a Epic informa o nível desejado. */
export interface Reward {
  /** Código do item, já limpo (`AccountResource:currency_mtxswap`). */
  item: string;
  /** Quantidade (1 quando a Epic não informa). */
  qty: number;
  level?: number;
}

/** Alerta no formato de rede: `region` é o ÍNDICE em `CompactWorld.regions` (evita repetir o nome 255 vezes). */
export interface CompactAlert {
  id: string;
  region: number;
  category: string;
  /** Nome curto do gerador da missão (`T3_R5_RtD`). Vazio quando a Epic não diz. */
  mission: string;
  rewards: Reward[];
}

/** Resposta enxuta do servidor. */
export interface CompactWorld {
  /** Quando o servidor montou esta resposta (ISO). */
  updatedAt: string;
  /** Quando o primeiro alerta acaba (ISO): a hora certa de pedir de novo. */
  expiresAt: string;
  regions: Array<{ id: string; name: string }>;
  alerts: CompactAlert[];
}

// ---------------------------------------------------------------------------------------------------------------------
// 3. Modelo de uso (o que a interface lista)
// ---------------------------------------------------------------------------------------------------------------------

/** Alerta pronto para listar: a região já vem com o nome. */
export interface Alert {
  id: string;
  /** Nome da região (ex.: "Plankerton"). */
  region: string;
  category: string;
  mission: string;
  rewards: Reward[];
}

/** Foto dos alertas num instante. */
export interface AlertsSnapshot {
  updatedAt: string;
  expiresAt: string;
  /** Nomes de região sem repetição, na ordem em que aparecem. */
  regions: string[];
  alerts: Alert[];
}

// ---------------------------------------------------------------------------------------------------------------------
// Descrições legíveis
// ---------------------------------------------------------------------------------------------------------------------

/** Grupos de recompensa que a interface sabe filtrar. */
export type RewardKind = 'vbucks' | 'survivor' | 'lead' | 'hero' | 'defender' | 'material' | 'perk' | 'currency' | 'other';

/** Descrição de uma recompensa. `label` é em inglês, pode ter `{variáveis}` (use `fillVars`) e vem vazio quando desconhecida. */
export interface RewardInfo {
  kind: RewardKind;
  label: string;
  vars?: Record<string, string>;
  /** Raridade em minúsculas (`common`…`mythic`), quando o código traz uma. */
  rarity?: string;
}

/** Categorias de alerta. */
export type AlertKind = 'miniboss' | 'mega' | 'storm' | 'other';

export interface AlertInfo {
  kind: AlertKind;
  label: string;
}

/** Contagens do dia. */
export interface AlertsSummary {
  total: number;
  /** Alertas com mini-chefe (inclui os mega alertas com mini-chefe). */
  miniboss: number;
  /** Quantos alertas dão V-Bucks. */
  vbAlerts: number;
  /** Soma de V-Bucks de todos os alertas. */
  vbTotal: number;
}

/** Opções de `listAlerts`. Tudo é opcional: sem opções, devolve todos os alertas na ordem de destaque. */
export interface ListOptions {
  /** Nome exato da região. Omitido ou `'all'` = todas. */
  region?: string | 'all';
  /** Só alertas que tenham este tipo de recompensa. Omitido ou `'all'` = qualquer. */
  reward?: RewardKind | 'all';
  /** Só alertas desta categoria (mega alerta, mini-chefe, tempestade…). */
  category?: AlertKind;
  /** `true` (padrão) = V-Bucks primeiro, depois mega alerta, mini-chefe, tempestade. `false` = ordem da Epic. */
  sort?: boolean;
}
