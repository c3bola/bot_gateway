/**
 * stw-alerts: alertas de missão do Salve o Mundo (Fortnite), em TypeScript puro.
 *
 * Esta pasta é autocontida: não importa nada do resto do app (nem React, nem i18n, nem rede). Para reusar em
 * outro projeto, copie a pasta inteira. Veja o README.md para o fluxo completo e exemplos.
 *
 * Fluxo típico:
 *   servidor:  world/info (Epic) --compactWorldInfo--> CompactWorld (JSON enxuto)
 *   cliente:   JSON --parseAlerts--> AlertsSnapshot --listAlerts--> lista para a tela
 */
export type {
  Alert,
  AlertInfo,
  AlertKind,
  AlertsSnapshot,
  AlertsSummary,
  CompactAlert,
  CompactWorld,
  ListOptions,
  Reward,
  RewardInfo,
  RewardKind,
  WorldInfo,
} from './types';

export { compactWorldInfo, shortGenerator } from './compact';
export { parseAlerts } from './parse';
export { ALERT_KIND_ORDER, describeAlert, describeMission, describeReward, fillVars, rewardKinds, vbucksOf } from './describe';
export { countByReward, hasMiniboss, listAlerts, matchesReward, sortAlerts, summarizeAlerts } from './list';
