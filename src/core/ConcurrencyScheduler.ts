type Task = () => Promise<void>;

class BotExecutionQueue {
  private activeCount = 0;
  private waitingQueue: Task[] = [];

  constructor(
    private concurrencyLimit: number = 10,
    private maxQueueSize: number = 100
  ) {}

  public enqueue(task: Task, botId: string): boolean {
    // Rejeita a tarefa se a fila atingir o limite de segurança da memória
    if (this.waitingQueue.length >= this.maxQueueSize) {
      console.warn(`[Scheduler] Fila cheia para o bot ${botId}. Tarefa descartada.`);
      return false;
    }

    this.waitingQueue.push(task);
    this.processNext(botId);
    return true;
  }

  private async processNext(botId: string) {
    if (this.activeCount >= this.concurrencyLimit || this.waitingQueue.length === 0) {
      return;
    }

    this.activeCount++;
    const task = this.waitingQueue.shift();

    if (task) {
      try {
        await task();
      } catch (error) {
        console.error(`[Scheduler] Falha isolada na tarefa do bot ${botId}:`, error);
      } finally {
        this.activeCount--;
        // Puxa a próxima tarefa da fila após finalizar
        this.processNext(botId);
      }
    } else {
      this.activeCount--;
    }
  }

  public hasCapacity(): boolean {
    return this.waitingQueue.length < this.maxQueueSize;
  }

  public getMetrics() {
    return { active: this.activeCount, waiting: this.waitingQueue.length };
  }
}

export class ConcurrencyScheduler {
  private static instance: ConcurrencyScheduler;
  private queues: Map<string, BotExecutionQueue> = new Map();

  private constructor() {}

  public static getInstance(): ConcurrencyScheduler {
    if (!ConcurrencyScheduler.instance) {
      ConcurrencyScheduler.instance = new ConcurrencyScheduler();
    }
    return ConcurrencyScheduler.instance;
  }

  private getQueue(botId: string): BotExecutionQueue {
    if (!this.queues.has(botId)) {
      // Configuração base: 10 tarefas simultâneas, máximo de 100 na fila de espera
      this.queues.set(botId, new BotExecutionQueue(10, 100));
    }
    return this.queues.get(botId)!;
  }

  public hasCapacity(botId: string): boolean {
    return this.getQueue(botId).hasCapacity();
  }

  public schedule(botId: string, task: Task): boolean {
    const queue = this.getQueue(botId);
    return queue.enqueue(task, botId);
  }

  public getQueueMetrics(botId: string) {
    return this.getQueue(botId).getMetrics();
  }
}

export const scheduler = ConcurrencyScheduler.getInstance();