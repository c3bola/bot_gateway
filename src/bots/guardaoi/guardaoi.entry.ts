import { Telegraf, Context } from 'telegraf';
import { configCache, GroupBotConfig } from '../../core/ConfigCache';

// Estendendo o Contexto do Telegraf para trafegar as nossas configurações
export interface GuardaoiContext extends Context {
  groupSettings?: GroupBotConfig;
}

export const setupGuardaoi = (bot: Telegraf<GuardaoiContext>) => {

  // 1. O Interceptador Global (Middleware de Contexto e Validação)
  bot.use(async (ctx, next) => {
    // Se for mensagem no privado (DM), podemos ignorar ou tratar de forma diferente
    if (ctx.chat?.type === 'private') {
      return next();
    }

    const chatId = ctx.chat?.id;
    if (!chatId) return;

    // Busca a configuração em O(1) na memória (ou no banco na primeira vez)
    // Usamos 'guardaoi' fixo aqui, ou podemos extrair do username se a lógica for compartilhada
    const config = await configCache.getConfig(chatId, 'guardaoi');

    // Se o bot não estiver habilitado para este grupo, encerramos a execução silenciosamente
    if (!config || !config.isEnabled) {
      return; 
    }

    // Injeta as configurações ricas (o seu JSON) no contexto
    ctx.groupSettings = config;

    // Libera a requisição para prosseguir para os filtros e comandos
    return next();
  });

  // 2. Os Filtros e Comandos já com contexto garantido
  bot.on('text', async (ctx) => {
    // O TypeScript agora entende que ctx.groupSettings existe
    const autoDetection = ctx.groupSettings?.configData?.autoDetection;

    if (autoDetection?.arabic?.status) {
      // Exemplo rápido: validação da regra do seu JSON
      const hasArabic = /[\u0600-\u06FF]/.test(ctx.message.text);
      if (hasArabic) {
        await ctx.deleteMessage();
        // Lógica de punição baseada em autoDetection.globalAction virá aqui
        return; 
      }
    }
  });

  bot.command('ban', (ctx) => {
    const punishments = ctx.groupSettings?.configData?.punishments;
    ctx.reply(`Executando /ban. Tipo configurado neste grupo: ${punishments?.banType}`);
  });
};