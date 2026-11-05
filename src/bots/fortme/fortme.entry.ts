import { Telegraf, Context } from 'telegraf';
// Import your Python worker service/queue here (e.g., PythonJobQueue)
// import { pythonQueue } from '../../core/PythonQueue'; 
import crypto from 'crypto';

export const setupFortme = (bot: Telegraf<Context>, botId: string) => {

  bot.command('colecao', async (ctx) => {
    // 1. Validate chat and user existence (defensive programming)
    const chatId = ctx.chat?.id;
    const userId = ctx.from?.id;
    if (!chatId || !userId) return;

    // 2. Send immediate progress notification to the user
    // This allows the Telegram webhook to complete quickly
    const progressMessage = await ctx.reply('⏳ Sua coleção está sendo gerada. Isso pode levar alguns minutos...');

    // 3. Generate a unique Correlation ID for traceability
    const jobId = crypto.randomUUID();

    // 4. Construct the payload required by the Python worker
    // The Python side needs these details to deliver the image later
    const jobPayload = {
      botId: botId,
      chatId: chatId,
      userId: userId,
      progressMessageId: progressMessage.message_id, // Important: to delete later
      jobId: jobId,
      command: 'colecao'
      // Add any other user data required by the image script here
    };

    // 5. Dispatch the job asynchronously (Fire-and-forget from the Gateway's perspective)
    // We DO NOT await the final image result here.
    try {
      // Example call to your Python integration (RabbitMQ, Redis Queue, HTTP, etc.)
      // await pythonQueue.enqueue(jobPayload);
      
      console.log(`[FortMe] Job de imagem enfileirado. JobID: ${jobId}, User: ${userId}`);
    } catch (error) {
      console.error(`[FortMe] Falha ao enfileirar job de imagem. JobID: ${jobId}`, error);
      // Optional: Inform the user that generation failed before it even started
      await ctx.telegram.editMessageText(
        chatId, 
        progressMessage.message_id, 
        undefined, 
        '❌ Ocorreu um erro ao iniciar a geração da coleção. Tente novamente mais tarde.'
      );
    }

    // 6. The function ends here. The webhook (Fastify) will return HTTP 200 immediately.
  });

};