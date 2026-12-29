/**
 * Valida o JSON enxuto (`CompactWorld`) e o transforma em `AlertsSnapshot`, o modelo que a interface lista.
 *
 * Princípio: tudo que vem da rede é `unknown`. Campo faltando ou do tipo errado nunca derruba a tela; o alerta
 * inválido é descartado e o resto segue. Só falha (lança) quando o conjunto inteiro é inutilizável.
 */
import type { Alert, AlertsSnapshot, Reward } from './types';

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const asString = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Valida uma recompensa; devolve `null` quando não tem código de item. */
function parseReward(raw: unknown): Reward | null {
  if (!isObject(raw) || typeof raw.item !== 'string') return null;
  const qty = typeof raw.qty === 'number' && Number.isFinite(raw.qty) ? raw.qty : 1;
  const level = typeof raw.level === 'number' && Number.isInteger(raw.level) ? raw.level : undefined;
  return { item: raw.item, qty, ...(level !== undefined ? { level } : {}) };
}

/**
 * @param data JSON recebido (normalmente de `/api/pve`).
 * @throws Error se não há nenhum alerta válido ou `expiresAt` não é uma data (a tela mostra "tente de novo").
 */
export function parseAlerts(data: unknown): AlertsSnapshot {
  const root = isObject(data) ? data : {};
  const rawRegions = Array.isArray(root.regions) ? root.regions : [];
  const regionName = (index: unknown): string => {
    const region = typeof index === 'number' ? rawRegions[index] : undefined;
    return isObject(region) ? asString(region.name) : '';
  };

  const alerts: Alert[] = [];
  for (const raw of Array.isArray(root.alerts) ? root.alerts : []) {
    if (!isObject(raw) || typeof raw.id !== 'string') continue;
    const region = regionName(raw.region);
    if (!region) continue; // alerta sem região conhecida não tem onde aparecer
    alerts.push({
      id: raw.id,
      region,
      category: asString(raw.category),
      mission: asString(raw.mission),
      rewards: (Array.isArray(raw.rewards) ? raw.rewards : []).map(parseReward).filter((r): r is Reward => r !== null),
    });
  }

  const expires = Date.parse(asString(root.expiresAt));
  if (alerts.length === 0 || !Number.isFinite(expires)) throw new Error('Unexpected Save the World data');
  const updated = Date.parse(asString(root.updatedAt));

  const names = rawRegions.map((r) => (isObject(r) ? asString(r.name) : '')).filter(Boolean);
  return {
    updatedAt: new Date(Number.isFinite(updated) ? updated : Date.now()).toISOString(),
    expiresAt: new Date(expires).toISOString(),
    regions: names.filter((name, i) => names.indexOf(name) === i), // sem repetição, na ordem original
    alerts,
  };
}
