import crypto from 'crypto';
import { ApiError } from '../../core/api/client';
import { BotRuntime } from '../../core/api/runtime';
import { MetricsBatch, TelegramUser } from '../../core/api/types';
import { every, Schedule } from '../../core/jobs/schedule';

const FLUSH_SECONDS = 60;
/** Mensagens mais próximas que isto entram no total, mas não na contagem que resiste a flood. */
const SPACED_MS = 30_000;
const MAX_PENDING = 60;
/** Bem abaixo do limite do contrato. */
const MAX_ITEMS = 5000;

type GroupCount = MetricsBatch['groups'][number];
type MemberCount = MetricsBatch['members'][number];

/** Dia e hora de Brasília. */
function momentOf(at: Date): { day: string; hour: number } {
  const [day, time] = at.toLocaleString('sv-SE', { timeZone: 'America/Sao_Paulo' }).split(' ');
  return { day, hour: Number(time.slice(0, 2)) };
}

/**
 * Conta as mensagens, entradas e saídas dos grupos e entrega os totais à API a cada minuto. O texto nunca é guardado nem enviado.
 * A contagem do último minuto se perde se o processo cair; numa parada normal ela é enviada antes.
 */
export class GroupMetrics {
  private groups = new Map<string, GroupCount>();
  private members = new Map<string, MemberCount>();
  private lastSpaced = new Map<string, number>();
  private pending: MetricsBatch[] = [];

  constructor(private readonly runtime: Pick<BotRuntime, 'reportMetrics'>) {}

  message(chatId: number, user: TelegramUser, at: Date): void {
    const { day } = momentOf(at);
    this.group(chatId, at).messages += 1;
    const key = `${chatId}:${user.id}`;
    const member = this.members.get(`${key}:${day}`) ?? { chatId, userId: user.id, name: '', day, messages: 0, spacedMessages: 0 };
    member.name = [user.firstName, user.lastName].filter(Boolean).join(' ').slice(0, 255) || String(user.id);
    member.username = user.username;
    member.messages += 1;
    if (at.getTime() - (this.lastSpaced.get(key) ?? 0) >= SPACED_MS) {
      member.spacedMessages += 1;
      this.lastSpaced.set(key, at.getTime());
    }
    this.members.set(`${key}:${day}`, member);
  }

  joined(chatId: number, at: Date): void { this.group(chatId, at).joins += 1; }
  left(chatId: number, at: Date): void { this.group(chatId, at).leaves += 1; }

  /** Um lote que falhou volta com o mesmo id: se a API já o tinha recebido, ela não conta de novo. */
  async flush(now = Date.now()): Promise<void> {
    const [groups, members] = [[...this.groups.values()], [...this.members.values()]];
    this.groups.clear();
    this.members.clear();
    for (const [key, at] of this.lastSpaced) if (now - at > SPACED_MS) this.lastSpaced.delete(key);
    for (let start = 0; start < Math.max(groups.length, members.length); start += MAX_ITEMS) {
      this.pending.push({ batchId: crypto.randomUUID(), groups: groups.slice(start, start + MAX_ITEMS), members: members.slice(start, start + MAX_ITEMS) });
    }
    if (this.pending.length > MAX_PENDING) console.warn(`[Métricas] ${this.pending.splice(0, this.pending.length - MAX_PENDING).length} lote(s) descartado(s): a API está há muito tempo sem responder.`);
    while (this.pending.length) {
      try {
        await this.runtime.reportMetrics(this.pending[0]);
      } catch (error) {
        // Recusado pelo contrato: repetir não adianta. Um 404 é a API antiga, que ainda não conhece a rota.
        const refused = error instanceof ApiError && [400, 404, 413].includes(error.status);
        if (!refused) throw error;
        console.warn('[Métricas] Lote recusado pela API:', error.message);
      }
      this.pending.shift();
    }
  }

  schedule(name: string): Schedule {
    const routine = every(FLUSH_SECONDS, name, () => this.flush());
    return { stop: async () => {
      await routine.stop();
      await this.flush().catch((error) => console.warn('[Métricas] As últimas contagens não foram enviadas:', error instanceof Error ? error.message : error));
    } };
  }

  private group(chatId: number, at: Date): GroupCount {
    const { day, hour } = momentOf(at);
    const key = `${chatId}:${day}:${hour}`;
    const count = this.groups.get(key) ?? { chatId, day, hour, messages: 0, joins: 0, leaves: 0 };
    this.groups.set(key, count);
    return count;
  }
}
