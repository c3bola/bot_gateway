import { readFileSync, writeFileSync } from 'node:fs';

/** `NOME_BOT_TOKEN=123:abc`, com ou sem aspas. O número antes do `:` é o do bot e não muda quando o token é revogado. */
const TOKEN_LINE = /^([ \t]*(?:export[ \t]+)?([A-Z0-9_]*BOT_TOKEN)[ \t]*=[ \t]*["']?)(\d+):([\w-]+)/gm;

export interface EnvTokenResult { updated: string[]; unknown: string[]; rejected: string[] }

/**
 * Troca em um .env os tokens que mudaram no banco. `isValid` pergunta ao Telegram: se o banco ainda estiver com o token
 * antigo, ele não pode passar por cima de um novo colocado à mão no arquivo.
 */
export async function syncEnvTokens(file: string, tokens: string[], isValid: (token: string) => Promise<boolean>): Promise<EnvTokenResult> {
  const byBot = new Map(tokens.map((token) => [token.split(':')[0], token]));
  const result: EnvTokenResult = { updated: [], unknown: [], rejected: [] };
  const content = readFileSync(file, 'utf8');
  const accepted = new Map<string, string>();
  for (const [, , name, bot, secret] of content.matchAll(TOKEN_LINE)) {
    const token = byBot.get(bot);
    if (!token) result.unknown.push(name);
    else if (token !== `${bot}:${secret}`) {
      if (await isValid(token)) { accepted.set(bot, token); result.updated.push(name); }
      else result.rejected.push(name);
    }
  }
  // Grava por cima do próprio arquivo, para manter o dono e as permissões.
  if (accepted.size) writeFileSync(file, content.replace(TOKEN_LINE, (line, start: string, _name, bot: string) => accepted.has(bot) ? start + accepted.get(bot) : line));
  return result;
}
