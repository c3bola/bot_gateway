import crypto from 'crypto';
import { FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config/env';

const digest = (value: string): Buffer => crypto.createHash('sha256').update(value).digest();

export const sameSecret = (received: string | undefined, expected: string): boolean => crypto.timingSafeEqual(digest(received ?? ''), digest(expected));

/** Rotas internas aceitam `Authorization: Bearer <GATEWAY_SECRET>` ou `X-Gateway-Secret`. */
export async function requireGatewaySecret(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const received = request.headers.authorization?.replace(/^Bearer\s+/i, '') ?? request.headers['x-gateway-secret'];
  if (!sameSecret(Array.isArray(received) ? received[0] : received, config.GATEWAY_SECRET)) {
    await reply.status(401).send({ message: 'Não autorizado.' });
  }
}
