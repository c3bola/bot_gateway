/**
 * Listar, filtrar, ordenar e resumir alertas. É a parte que a interface chama o tempo todo.
 *
 * Todas as funções são puras e NUNCA alteram a lista recebida (devolvem uma nova), então servem direto
 * em `useMemo`/selectors sem cuidado extra.
 */
import { ALERT_KIND_ORDER, describeAlert, describeReward, vbucksOf } from './describe';
import type { Alert, AlertsSummary, ListOptions, RewardKind } from './types';

/** O mínimo que as funções abaixo precisam de um alerta (aceita também o formato de rede). */
type AlertLike = Pick<Alert, 'category' | 'rewards'>;

/** O alerta tem pelo menos uma recompensa deste tipo? `'all'` aceita qualquer um. */
export const matchesReward = (alert: AlertLike, kind: RewardKind | 'all'): boolean =>
  kind === 'all' || alert.rewards.some((r) => describeReward(r.item).kind === kind);

/** O alerta envolve mini-chefe? (mini-chefe comum, ou mega alerta cujo código traz `Miniboss`.) */
export const hasMiniboss = (alert: AlertLike): boolean => {
  const kind = describeAlert(alert.category).kind;
  return kind === 'miniboss' || (kind === 'mega' && /Miniboss/.test(alert.category));
};

/**
 * Ordem de destaque: alertas com V-Bucks primeiro, depois mega alerta, mini-chefe, tempestade e o resto.
 * Empates mantêm a ordem original da Epic (ordenação estável por índice).
 */
export function sortAlerts<A extends AlertLike>(alerts: readonly A[]): A[] {
  return alerts
    .map((alert, index) => ({
      alert,
      index,
      vbucksRank: vbucksOf(alert.rewards) > 0 ? 0 : 1,
      kindRank: ALERT_KIND_ORDER[describeAlert(alert.category).kind],
    }))
    .sort((a, b) => a.vbucksRank - b.vbucksRank || a.kindRank - b.kindRank || a.index - b.index)
    .map((x) => x.alert);
}

/**
 * Lista os alertas aplicando filtros e ordem. Ponto de entrada principal do módulo.
 *
 * @example
 * // Só os alertas de V-Bucks em Plankerton:
 * listAlerts(snapshot.alerts, { region: 'Plankerton', reward: 'vbucks' });
 */
export function listAlerts(alerts: readonly Alert[], options: ListOptions = {}): Alert[] {
  const { region = 'all', reward = 'all', category, sort = true } = options;
  const filtered = alerts.filter(
    (a) =>
      (region === 'all' || a.region === region) &&
      matchesReward(a, reward) &&
      (category === undefined || describeAlert(a.category).kind === category)
  );
  return sort ? sortAlerts(filtered) : filtered;
}

/** Números do dia: total, mini-chefes e V-Bucks. */
export function summarizeAlerts(alerts: readonly AlertLike[]): AlertsSummary {
  const withVbucks = alerts.filter((a) => vbucksOf(a.rewards) > 0);
  return {
    total: alerts.length,
    miniboss: alerts.filter(hasMiniboss).length,
    vbAlerts: withVbucks.length,
    vbTotal: withVbucks.reduce((sum, a) => sum + vbucksOf(a.rewards), 0),
  };
}

/** Quantos alertas há de cada tipo de recompensa (para mostrar "V-Bucks (3)" nos filtros). */
export function countByReward(alerts: readonly AlertLike[], kinds: readonly RewardKind[]): Record<RewardKind, number> {
  const counts = Object.fromEntries(kinds.map((k) => [k, 0])) as Record<RewardKind, number>;
  for (const kind of kinds) counts[kind] = alerts.filter((a) => matchesReward(a, kind)).length;
  return counts;
}
