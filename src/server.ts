import Fastify from 'fastify';
import { config } from './config/env';
import { BotRegistry } from './core/BotRegistry';
import { dbPool } from './core/database';
import { connectRedis, closeRedis, redisClient } from './core/redis';
import { adminRoutes } from './core/adminRoutes';
import { scheduler } from './core/ConcurrencyScheduler';

const fastify = Fastify({ logger: true });
const botRegistry = new BotRegistry();

// ---------------------------------------------------------
// HEALTH CHECKS (Phase 11)
// ---------------------------------------------------------

// Liveness: Confirms the Node.js process is running.
fastify.get('/health/live', async (_, reply) => {
  return reply.status(200).send({ status: 'alive' });
});

// Readiness: Confirms the Gateway can accept useful work (DB & Redis connected).
fastify.get('/health/ready', async (_, reply) => {
  try {
    // Ping PostgreSQL
    await dbPool.query('SELECT 1');
    // Ping Redis
    await redisClient.ping();
    
    return reply.status(200).send({ status: 'ready' });
  } catch (error) {
    fastify.log.error(error, '[Health] Readiness check failed.');
    return reply.status(503).send({ status: 'unavailable' });
  }
});

// ---------------------------------------------------------
// SERVER STARTUP
// ---------------------------------------------------------

const start = async () => {
  try {
    await connectRedis();
    
    await dbPool.query('SELECT 1');
    console.log('📦 Conectado ao PostgreSQL com sucesso.');

    await fastify.register(adminRoutes);
    await botRegistry.loadAndConfigureRoutes(fastify);

    await fastify.listen({ port: config.PORT, host: '0.0.0.0' });
    console.log(`🚀 Gateway rodando na porta ${config.PORT}`);
  } catch (err) {
    fastify.log.error(err);
    process.exit(1);
  }
};

start();

// ---------------------------------------------------------
// GRACEFUL SHUTDOWN (Phase 10)
// ---------------------------------------------------------

const shutdown = async (signal: string) => {
  console.log(`\n[Shutdown] Received ${signal}. Starting graceful shutdown sequence...`);

  try {
    // 1. Stop accepting new HTTP requests
    await fastify.close();
    console.log('[Shutdown] Fastify stopped accepting new requests.');

    // 2. Allow safe in-flight work to complete (Drain bounded scheduler)
    // Here we wait a few seconds to let active bot tasks finish.
    // In a fully advanced scenario, you'd check scheduler metrics until activeCount === 0.
    console.log('[Shutdown] Waiting for in-flight tasks to drain...');
    await new Promise(resolve => setTimeout(resolve, 3000));

    // 3. Close Redis connection
    await closeRedis();
    
    // 4. Close PostgreSQL pool
    await dbPool.end();
    console.log('[Shutdown] PostgreSQL pool closed.');

    // 5. Exit cleanly
    console.log('[Shutdown] Cleanup complete. Exiting process.');
    process.exit(0);
  } catch (error) {
    console.error('[Shutdown] Error during shutdown cleanup:', error);
    process.exit(1);
  }
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));