import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { config } from '../config/env';
import { configCache } from './ConfigCache';

interface InvalidateCacheBody {
  platformChatId: string | number;
  botId: string;
}

export async function adminRoutes(fastify: FastifyInstance) {
  
  fastify.post('/api/cache/invalidate', async (request: FastifyRequest<{ Body: InvalidateCacheBody }>, reply: FastifyReply) => {
    
    // 1. Autenticação da requisição
    const authHeader = request.headers['authorization'] || request.headers['x-gateway-secret'];
    const isAuthorized = authHeader === config.GATEWAY_SECRET || authHeader === `Bearer ${config.GATEWAY_SECRET}`;
    
    if (!isAuthorized) {
      request.log.warn('Tentativa de invalidação de cache não autorizada.');
      return reply.status(401).send({ error: 'Não autorizado' });
    }

    const { platformChatId, botId } = request.body || {};

    // 2. Validação dos identificadores de bot e comunidade
    if (!platformChatId || !botId) {
      return reply.status(400).send({ error: 'Os campos platformChatId e botId são obrigatórios.' });
    }

    try {
      // 3. Executa a deleção no Redis
      await configCache.invalidateConfig(platformChatId, botId);
      return reply.status(200).send({ 
        ok: true, 
        message: `Cache do bot ${botId} no chat ${platformChatId} invalidado com sucesso.` 
      });
    } catch (error) {
      request.log.error(error, '[AdminRoutes] Erro ao invalidar cache.');
      return reply.status(500).send({ error: 'Erro interno ao invalidar cache.' });
    }
  });
}