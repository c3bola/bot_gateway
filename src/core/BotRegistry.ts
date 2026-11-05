import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { Telegraf } from 'telegraf';
import { botRepository } from './repositories/BotRepository';
import { setupFortme } from '../bots/fortme/fortme.entry';
import { setupGuardaoi } from '../bots/guardaoi/guardaoi.entry';
import { scheduler } from './ConcurrencyScheduler'; // <-- Importação do agendador
import { TelegramLogger } from './TelegramLogger';
import { IdempotencyManager } from './IdempotencyManager';

const moduleStrategies: Record<string, (bot: Telegraf, botId: string) => void> = {
  'Engajamento': setupFortme,
  'Moderação': setupGuardaoi,
};

export class BotRegistry {
  private bots: Map<string, Telegraf> = new Map();

  public async loadAndConfigureRoutes(fastify: FastifyInstance) {
    try {
      const activeBots = await botRepository.getActiveBots();

      for (const botData of activeBots) {
        const routeSlug = botData.id_bot.trim(); 
        const effectiveBotId = routeSlug === 'ioguard' ? 'guardaoi' : routeSlug;
        const effectiveCategory = routeSlug === 'ioguard' ? 'Moderação' : botData.category;

        const bot = new Telegraf(botData.bot_token);
        const setupStrategy = moduleStrategies[effectiveCategory];
        
        if (setupStrategy) {
          setupStrategy(bot, effectiveBotId);
        } else {
          console.warn(`[Aviso] Nenhuma estratégia para a categoria: ${effectiveCategory}`);
        }

        // Bot-specific failure isolation. We catch errors and forward them to the Logger.
        bot.catch((err, ctx) => {
          // Log locally for server observability
          console.error(`[Erro - Bot: ${effectiveBotId}]`, err);

          // Extract useful context without passing the entire heavy Telegraf object
          const errorContext = {
            updateType: ctx.updateType,
            chatId: ctx.chat?.id,
            userId: ctx.from?.id
          };

          // Send the alert asynchronously without blocking the event loop
          TelegramLogger.sendErrorLog({
            botId: effectiveBotId,
            error: err as Error,
            context: errorContext
          });
        });
        this.bots.set(routeSlug, bot);

       // 1. Defina uma interface básica para ajudar o TypeScript a entender o payload
        interface TelegramUpdate {
          update_id?: number;
          [key: string]: any; // Permite outras propriedades dinâmicas do Telegram
        }

        fastify.post(
          `/webhook/${routeSlug}`, 
          async (request: FastifyRequest<{ Body: TelegramUpdate }>, reply: FastifyReply) => {
            
            // 2. Tipamos o body recebido do Fastify
            const updateBody = request.body;
            const updateId = updateBody?.update_id;

            // Verificação de Idempotência
            if (updateId) {
              const isNew = await IdempotencyManager.isNewUpdate(effectiveBotId, updateId);
              if (!isNew) {
                console.warn(`[BotRegistry] Duplicate update ignored. Bot: ${effectiveBotId}, UpdateID: ${updateId}`);
                return reply.status(200).send({ ok: true, note: 'duplicate_ignored' });
              }
            }

            // 3. Encapsulamento da tarefa com "as any" para satisfazer a tipagem estrita do Telegraf
            const updateTask = async () => {
              await bot.handleUpdate(updateBody as any);
            };

            // Envio para o agendador
            const accepted = scheduler.schedule(effectiveBotId, updateTask);

            if (!accepted) {
              console.warn(`[BotRegistry] Overload detected. Update dropped for ${effectiveBotId}`);
            }

            return reply.status(200).send({ ok: true });
          }
        );

        console.log(`[BotRegistry] Rota /webhook/${routeSlug} ativa -> Processando como [${effectiveBotId}]`);
      }
    } catch (error) {
      console.error('[BotRegistry] Falha ao configurar rotas:', error);
      throw error;
    }
  }
}