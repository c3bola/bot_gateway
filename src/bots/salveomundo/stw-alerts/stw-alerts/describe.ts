/**
 * Nomes legíveis para o que a Epic manda só como código: recompensas, categorias de alerta e tipos de missão.
 *
 * Regras de projeto:
 *  - Funções puras, sem estado: mesma entrada, mesma saída.
 *  - Os rótulos são em INGLÊS e iguais aos do jogo (o site não os traduz). Quem quiser traduzir usa o `label`
 *    como chave de dicionário e preenche as `{variáveis}` com `fillVars`.
 *  - Código desconhecido NÃO é inventado: o rótulo volta vazio e a interface decide se esconde.
 *  - Os nomes foram montados a partir dos códigos e da memória do jogo; não foram conferidos dentro do jogo.
 */
import type { AlertInfo, AlertKind, Reward, RewardInfo, RewardKind } from './types';

/** Preenche as variáveis `{x}` de um rótulo (variável ausente vira texto vazio). */
export const fillVars = (label: string, vars?: Record<string, string>): string =>
  label.replace(/\{(\w+)\}/g, (_, key: string) => vars?.[key] ?? '');

// ---- Tabelas de apoio -----------------------------------------------------------------------------------------------

/** Sufixo de raridade nos códigos da Epic → nome em inglês. */
const RARITY_NAME: Record<string, string> = {
  c: 'Common',
  uc: 'Uncommon',
  r: 'Rare',
  vr: 'Epic',
  sr: 'Legendary',
  ur: 'Mythic',
};

/** Sufixo de raridade → chave de cor usada pelo site (`common`…`mythic`). */
const RARITY_KEY: Record<string, string> = {
  c: 'common',
  uc: 'uncommon',
  r: 'rare',
  vr: 'epic',
  sr: 'legendary',
  ur: 'mythic',
};

/** Material de evolução por nível (`reagent_c_t02`). */
const MATERIAL_BY_TIER: Record<string, string> = {
  t01: 'Pure Drop of Rain',
  t02: 'Lightning in a Bottle',
  t03: 'Eye of the Storm',
  t04: 'Storm Shard',
};

/** Classe do herói pelo código interno (`hid_commando_…`). */
const HERO_CLASS: Record<string, string> = {
  commando: 'Soldier',
  ninja: 'Ninja',
  outlander: 'Outlander',
  constructor: 'Constructor',
};

/** Tipo de defensor pelo código (`did_defenderassault_…`). */
const DEFENDER_KIND: Record<string, string> = {
  assault: 'Assault defender',
  pistol: 'Pistol defender',
  shotgun: 'Shotgun defender',
  sniper: 'Sniper defender',
  melee: 'Melee defender',
};

// ---- Recompensas ----------------------------------------------------------------------------------------------------

/**
 * Descreve uma recompensa a partir do `itemType` da Epic.
 *
 * @example
 * describeReward('AccountResource:currency_mtxswap'); // { kind: 'vbucks', label: 'V-Bucks' }
 * describeReward('Worker:workerbasic_sr_t01');        // { kind: 'survivor', label: '{rarity} survivor', vars: { rarity: 'Legendary' }, … }
 */
export function describeReward(itemType: string): RewardInfo {
  const [type = '', rawId = ''] = String(itemType).split(':');
  const id = rawId.toLowerCase();
  // A raridade vem como sufixo: `_sr`, `_sr_t01`, `_sr_`.
  const rar = /_(c|uc|r|vr|sr|ur)(?:_t\d+)?(?:$|_)/.exec(id)?.[1];
  const rarity = rar ? RARITY_KEY[rar] : undefined;
  const rarityName = rar ? RARITY_NAME[rar] : undefined;

  if (type === 'AccountResource') {
    if (/currency_mtxswap/.test(id)) return { kind: 'vbucks', label: 'V-Bucks' };

    const material = /^reagent_c_(t0\d)$/.exec(id);
    if (material && MATERIAL_BY_TIER[material[1]]) return { kind: 'material', label: MATERIAL_BY_TIER[material[1]] };

    if (id === 'reagent_alteration_generic') return { kind: 'perk', label: 'RE-PERK!' };
    const perkUp = /^reagent_alteration_upgrade_(uc|r|vr|sr)$/.exec(id);
    if (perkUp) {
      return { kind: 'perk', label: '{rarity} Perk-UP', vars: { rarity: RARITY_NAME[perkUp[1]] }, rarity: RARITY_KEY[perkUp[1]] };
    }
    if (id === 'reagent_alteration_ele_fire') return { kind: 'perk', label: 'Fire-UP' };
    if (id === 'reagent_alteration_ele_water') return { kind: 'perk', label: 'Frost-UP' };
    if (id === 'reagent_alteration_ele_nature') return { kind: 'perk', label: 'Amp-UP' };

    if (id === 'phoenixxp_reward') return { kind: 'currency', label: 'Phoenix XP' };
    if (id === 'campaign_event_currency' || id === 'eventcurrency_scaling') return { kind: 'currency', label: 'Event currency' };
    return { kind: 'other', label: '' };
  }

  if (type === 'Worker') {
    // `manager…` = sobrevivente líder; o resto = sobrevivente comum.
    if (/^manager/.test(id)) return { kind: 'lead', label: '{rarity} lead survivor', vars: { rarity: rarityName ?? '' }, rarity };
    return { kind: 'survivor', label: '{rarity} survivor', vars: { rarity: rarityName ?? '' }, rarity };
  }

  if (type === 'Hero') {
    const cls = /^hid_([a-z]+)_/.exec(id)?.[1];
    const name = cls ? HERO_CLASS[cls] : undefined;
    return name ? { kind: 'hero', label: '{class} hero', vars: { class: name } } : { kind: 'hero', label: 'Hero' };
  }

  if (type === 'Defender') {
    const kind = /^did_defender([a-z]+)_/.exec(id)?.[1];
    return { kind: 'defender', label: (kind && DEFENDER_KIND[kind]) || 'Defender', rarity };
  }

  return { kind: 'other', label: '' };
}

/** Tipos de recompensa distintos de uma lista, sem repetir. */
export const rewardKinds = (rewards: Reward[]): RewardKind[] => [...new Set(rewards.map((r) => describeReward(r.item).kind))];

/** Total de V-Bucks de uma lista de recompensas (0 quando não há). Quantidade inválida conta como 0. */
export const vbucksOf = (rewards: Reward[]): number =>
  rewards.reduce((sum, r) => (describeReward(r.item).kind === 'vbucks' ? sum + (Number.isFinite(r.qty) ? r.qty : 0) : sum), 0);

// ---- Categoria do alerta --------------------------------------------------------------------------------------------

/**
 * Descreve a categoria do alerta (`Storm_MinibossActive`, `MegaAlertCategory_MinibossF`, `Storm_FirePassive`…).
 * Categoria que não conhecemos vira `{ kind: 'other', label: 'Alert' }`.
 */
export function describeAlert(category: string): AlertInfo {
  const c = String(category);
  if (/^MegaAlertCategory/.test(c)) {
    // Sufixos F/I/L (fogo, gelo, raio) indicam mega alerta com mini-chefe.
    return /Miniboss(F|I|L)$/.test(c) ? { kind: 'mega', label: 'Mega alert · Mini-boss' } : { kind: 'mega', label: 'Mega alert' };
  }
  if (/MinibossActive$/.test(c)) return { kind: 'miniboss', label: 'Mini-boss' };
  if (/FirePassive$/.test(c)) return { kind: 'storm', label: 'Fire storm' };
  if (/IcePassive$/.test(c)) return { kind: 'storm', label: 'Frost storm' };
  if (/LightningPassive$/.test(c)) return { kind: 'storm', label: 'Lightning storm' };
  if (/MutantStonewoodPassive$/.test(c)) return { kind: 'storm', label: 'Mutant storm' };
  return { kind: 'other', label: 'Alert' };
}

/** Ordem de destaque das categorias na lista (menor primeiro). */
export const ALERT_KIND_ORDER: Record<AlertKind, number> = { mega: 0, miniboss: 1, storm: 2, other: 3 };

// ---- Tipo da missão -------------------------------------------------------------------------------------------------

/**
 * Padrões do nome do gerador da Epic → nome da missão. A ordem importa: vale o primeiro que casar.
 * Siglas (`RtD`, `DtB`…) são comparadas com maiúsculas/minúsculas quando seriam ambíguas.
 */
const MISSIONS: ReadonlyArray<readonly [RegExp, string]> = [
  [/(^|_)(RtD|RetrieveTheData)(_|$)/i, 'Retrieve the Data'],
  [/(^|_)(RtL|RideTheLightning)(_|$)/i, 'Ride the Lightning'],
  [/(^|_)RtS(_|$)/, 'Rescue the Survivors'],
  [/(^|_)(EtSurvivors|EvacuateTheSurvivors)(_|$)/i, 'Evacuate the Survivors'],
  [/(^|_)EtShelter(_|$)/i, 'Evacuate the Shelter'],
  [/(^|_)DtB(_|$)/, 'Deliver the Bomb'],
  [/(^|_)(DtE|DestroyTheEncampments)(_|$)/i, 'Destroy the Encampments'],
  [/(^|_)(LtB|LaunchTheBalloon)(_|$)/i, 'Launch the Balloon'],
  [/(^|_)LtR(_|$)/, 'Launch the Rocket'],
  [/(^|_)Resupply/i, 'Resupply'],
  [/(^|_)BuildTheRadarGrid(_|$)/i, 'Build the Radar Grid'],
  [/(^|_)EliminateAndCollect/i, 'Eliminate and Collect'],
  [/(^|_)RefuelTheBase(_|$)/i, 'Refuel the Base'],
  [/(^|_)TrapTheStorm(_|$)/i, 'Trap the Storm'],
  [/(^|_)(Cat\d)?FtS(_|$)/, 'Fight the Storm'],
];

/** Nome do tipo de missão a partir do gerador (`T3_R5_RtD`). Texto vazio = tipo desconhecido (não inventamos). */
export function describeMission(generator: string): string {
  for (const [pattern, label] of MISSIONS) if (pattern.test(generator)) return label;
  return '';
}
