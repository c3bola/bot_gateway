import crypto from 'crypto';
import { config } from '../../config/env';
import { currentActor } from '../actor';

/** Falha ao falar com a fnbr-api. `status` é o HTTP da resposta, 502 sem conexão e 504 no tempo limite. */
export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly correlationId: string) {
    super(message);
    this.name = 'ApiError';
  }

  /** Erros 4xx trazem mensagem escrita para o usuário; os demais, não. */
  get isUserFacing(): boolean {
    return this.status >= 400 && this.status < 500 && this.status !== 401;
  }
}

export async function apiRequest<T>(method: string, path: string, body?: unknown, correlationId: string = crypto.randomUUID(), timeoutMs = config.FNBR_API_TIMEOUT_MS): Promise<T> {
  const headers: Record<string, string> = { 'x-correlation-id': correlationId };
  if (config.FNBR_API_TOKEN) headers.authorization = `Bearer ${config.FNBR_API_TOKEN}`;
  const actorId = currentActor();
  if (actorId) headers['x-telegram-actor'] = String(actorId);
  const isForm = body instanceof FormData;
  if (body !== undefined && !isForm) headers['content-type'] = 'application/json';

  let response: Response;
  let payload: unknown;
  try {
    response = await fetch(`${config.FNBR_API_BASE_URL}${path}`, {
      method, headers, body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    payload = response.status === 204 ? undefined : await response.json().catch(() => null);
  } catch (error) {
    const timedOut = (error as Error).name === 'TimeoutError';
    throw new ApiError(timedOut ? 'A FNBR API demorou para responder.' : 'Falha de comunicação com a FNBR API.', timedOut ? 504 : 502, correlationId);
  }
  if (!response.ok) {
    const { message, error } = (payload ?? {}) as { message?: unknown; error?: unknown };
    const text = [message, error].find((value) => typeof value === 'string') as string | undefined;
    throw new ApiError(text ?? `A FNBR API respondeu com HTTP ${response.status}.`, response.status, correlationId);
  }
  if (payload === null) throw new ApiError('Resposta inválida da FNBR API.', 502, correlationId);
  return payload as T;
}

/** Endereços `/uploads/...` são relativos à origem da API. */
export function apiAssetUrl(url: string): string {
  return new URL(url, config.FNBR_API_BASE_URL).toString();
}

/** Arquivos da própria API podem não ser visíveis para o Telegram, então o gateway baixa e envia. */
export function isApiAsset(url: string): boolean {
  return new URL(apiAssetUrl(url)).origin === new URL(config.FNBR_API_BASE_URL).origin;
}
