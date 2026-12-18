import multipart from '@fastify/multipart';
import Fastify from 'fastify';
import { registerFortmeDeliveryRoute } from './bots/fortme';
import { config } from './config/env';
import { BotRegistry } from './core/BotRegistry';
import { dbPool } from './core/database';
import { registerInternalRoutes } from './core/internalRoutes';
import { startAnnouncements } from './core/jobs/announcements';
import { Schedule } from './core/jobs/schedule';
import { closeRedis, connectRedis, redisClient } from './core/redis';

// O Telegram aceita fotos de até 10 MB.
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

const fastify = Fastify({ logger: true });
const botRegistry = new BotRegistry();
let announcements: Schedule | undefined;

// Liveness: o processo está rodando.
fastify.get('/health/live', async () => ({ status: 'alive' }));

// Readiness: banco e Redis respondem.
fastify.get('/health/ready', async (_, reply) => {
  try {
    await dbPool.query('SELECT 1');
    await redisClient.ping();
    return { status: 'ready' };
  } catch (error) {
    fastify.log.error(error, '[Health] Readiness check failed.');
    return reply.status(503).send({ status: 'unavailable' });
  }
});

async function start(): Promise<void> {
  try {
    await connectRedis();
    await dbPool.query('SELECT 1');
    console.log('📦 Conectado ao PostgreSQL com sucesso.');

    await fastify.register(multipart, { limits: { fileSize: MAX_IMAGE_BYTES, files: 1 } });
    await registerInternalRoutes(fastify, botRegistry);
    registerFortmeDeliveryRoute(fastify, botRegistry);
    await botRegistry.loadAndConfigureRoutes(fastify);
    announcements = startAnnouncements(botRegistry);

    await fastify.listen({ port: config.PORT, host: '0.0.0.0' });
    console.log(`🚀 Gateway rodando na porta ${config.PORT}`);
  } catch (err) {
    fastify.log.error(err);
    process.exit(1);
  }
}

let stopping = false;

async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  console.log(`\n[Shutdown] ${signal} recebido. Encerrando...`);
  const forceExit = setTimeout(() => {
    console.error('[Shutdown] Tempo limite atingido; encerrando forçadamente.');
    process.exit(1);
  }, 10_000);
  forceExit.unref();
  try {
    // Para de receber updates e rotinas, espera o que está em andamento e só então fecha as conexões.
    await fastify.close();
    await Promise.all([botRegistry.stop(), announcements?.stop()]);
    await new Promise((resolve) => setTimeout(resolve, 3000));
    await closeRedis();
    await dbPool.end();
    clearTimeout(forceExit);
    console.log('[Shutdown] Encerrado.');
    process.exit(0);
  } catch (error) {
    clearTimeout(forceExit);
    console.error('[Shutdown] Erro ao encerrar:', error);
    process.exit(1);
  }
}

process.on('unhandledRejection', (reason) => {
  console.error('[Gateway] Promise rejeitada sem tratamento:', reason);
});
process.on('uncaughtException', (error) => {
  console.error('[Gateway] Exceção não capturada:', error);
  void shutdown('uncaughtException');
});
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
void start();
