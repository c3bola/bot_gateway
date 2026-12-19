export interface Schedule { stop: () => Promise<void> }

/** Repete a tarefa no intervalo, sem sobrepor execuções; `firstAfter` adianta a primeira. `stop` espera a execução atual terminar. */
export function every(seconds: number, name: string, task: () => Promise<unknown>, firstAfter = seconds): Schedule {
  let timer: NodeJS.Timeout;
  let stopped = false;
  let running: Promise<void> = Promise.resolve();
  const run = async () => {
    try {
      await task();
    } catch (error) {
      console.error(`[Rotina] Falha em ${name}:`, error instanceof Error ? error.message : error);
    }
    if (!stopped) timer = setTimeout(start, seconds * 1000);
  };
  const start = () => { running = run(); };
  timer = setTimeout(start, firstAfter * 1000);
  return { stop: () => { stopped = true; clearTimeout(timer); return running; } };
}
