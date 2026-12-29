/**
 * Resposta crua da Epic (`world/info`) → formato enxuto (`CompactWorld`).
 *
 * Roda em QUALQUER ambiente com JavaScript moderno (Node, navegador, worker). Não faz rede e não conhece
 * credenciais: quem busca o `world/info` (e guarda a conta da Epic) é problema de quem chama.
 *
 * ATENÇÃO: a função da Vercel (`api/_pve.js`) é JavaScript e não importa TypeScript, então tem uma cópia desta
 * lógica. O teste `e2e/unit.stw.spec.js` compara as duas com a mesma entrada; se mudar uma, mude a outra.
 */
import type { CompactAlert, CompactWorld, Reward, WorldInfo } from './types';

/** Nome curto do gerador: `/Game/…/MissionGen_T3_R5_RtD.MissionGen_T3_R5_RtD` → `T3_R5_RtD`. */
export const shortGenerator = (path: unknown): string =>
  String(path ?? '')
    .split('/')
    .pop()!
    .split('.')[0]
    .replace(/^MissionGen_/, '');

/** Mantém só caracteres seguros de um código da Epic (vira texto na tela e chave de cache) e limita o tamanho. */
const cleanId = (s: unknown): string => String(s ?? '').replace(/[^A-Za-z0-9_:.-]/g, '').slice(0, 80);

type Theater = NonNullable<WorldInfo['theaters']>[number];

/** Regiões de teste/depuração da Epic não são do jogo de verdade e ficam de fora. */
const isTestTheater = (t: Theater | undefined): boolean =>
  !t || t.bIsTestTheater === true || t.bHideLikeTestTheater === true || /\[TEST\]|debug/i.test(String(t.displayName ?? ''));

/**
 * Reduz o `world/info` aos alertas de missão ainda válidos.
 *
 * @param world Resposta da Epic (só os campos de `WorldInfo` são lidos).
 * @param now   Relógio injetável (ms) para testes. Alertas com `availableUntil` anterior a `now` são descartados.
 * @throws Error se a resposta não tem o formato esperado ou não sobra nenhum alerta (melhor falhar alto do que
 *         cachear uma lista vazia por 10 minutos).
 */
export function compactWorldInfo(world: WorldInfo | null | undefined, now: number = Date.now()): CompactWorld {
  const theaters = Array.isArray(world?.theaters) ? world!.theaters! : [];
  const missionBlocks = Array.isArray(world?.missions) ? world!.missions! : [];
  const alertBlocks = Array.isArray(world?.missionAlerts) ? world!.missionAlerts! : [];
  if (!theaters.length || !alertBlocks.length) throw new Error('unexpected world info');

  const regions: Array<{ id: string; name: string }> = [];
  const alerts: CompactAlert[] = [];
  let expiresAt = Infinity; // o primeiro alerta a acabar define quando vale pedir de novo

  for (const block of alertBlocks) {
    const theater = theaters.find((t) => t && t.uniqueId === block.theaterId);
    const list = Array.isArray(block.availableMissionAlerts) ? block.availableMissionAlerts : [];
    if (!theater || isTestTheater(theater) || list.length === 0) continue;

    // tileIndex → tipo da missão naquela casa do mapa.
    const missionByTile = new Map<unknown, string>();
    const missionBlock = missionBlocks.find((m) => m && m.theaterId === block.theaterId);
    for (const m of missionBlock?.availableMissions ?? []) missionByTile.set(m.tileIndex, shortGenerator(m.missionGenerator));

    // Só entram regiões que têm alerta: a região é criada na primeira vez que aparece.
    let region = regions.findIndex((r) => r.id === block.theaterId);
    if (region < 0) region = regions.push({ id: String(block.theaterId), name: String(theater.displayName ?? '') }) - 1;

    for (const a of list) {
      const until = Date.parse(String(a.availableUntil));
      if (Number.isFinite(until) && until <= now) continue; // alerta que já acabou
      if (Number.isFinite(until)) expiresAt = Math.min(expiresAt, until);

      const rewards: Reward[] = (a.missionAlertRewards?.items ?? [])
        .filter((i) => i && typeof i.itemType === 'string')
        .map((i) => {
          const desired = i.attributes?.desired_level;
          const level = Number.isInteger(desired) ? (desired as number) : undefined;
          return { item: cleanId(i.itemType), qty: Number.isFinite(i.quantity) ? (i.quantity as number) : 1, ...(level ? { level } : {}) };
        });

      alerts.push({
        id: cleanId(a.missionAlertGuid),
        region,
        category: cleanId(a.categoryName),
        mission: missionByTile.get(a.tileIndex) || '',
        rewards,
      });
    }
  }

  if (alerts.length === 0) throw new Error('no alerts');
  return {
    updatedAt: new Date(now).toISOString(),
    // Sem data nos alertas, tenta de novo em 1 h.
    expiresAt: new Date(Number.isFinite(expiresAt) ? expiresAt : now + 3_600_000).toISOString(),
    regions: regions.map((r) => ({ id: r.id.slice(0, 32), name: r.name })),
    alerts,
  };
}
