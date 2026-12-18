const running = new Set<string>();

/**
 * Trabalhos longos (avisos, sincronizações) não podem segurar a fila do bot nem o prazo do Telegraf.
 * Pedir de novo um trabalho que ainda está em andamento não o duplica.
 */
export function runInBackground(name: string, task: () => Promise<unknown>): void {
  if (running.has(name)) return;
  running.add(name);
  void task()
    .catch((error) => console.error(`[Sorteio] Falha ao ${name}:`, error instanceof Error ? error.message : error))
    .finally(() => running.delete(name));
}
