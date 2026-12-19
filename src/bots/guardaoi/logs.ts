/** Tipos de log do GuardaOi. Cada um pode ter o seu tópico, definido com /logoi. */
export const LOG_KINDS: Record<string, string> = {
  'boas-vindas': 'Boas-vindas', ban: 'Ban', liberacao: 'Liberação', warn: 'Warn', mute: 'Mute', deteccao: 'Detecção', erro: 'Erro',
  configuracao: 'Configuração', rotinas: 'Rotinas', divulgacao: 'Divulgação', votacao: 'Votação', clubinho: 'Clubinho', extra: 'Extra',
};
const ALIASES: Record<string, string> = { gif: 'rotinas', gifs: 'rotinas', rotina: 'rotinas', config: 'configuracao', welcome: 'boas-vindas', 'boas_vindas': 'boas-vindas' };

export function logKind(input: string): string | null {
  const name = input.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
  const kind = ALIASES[name] ?? name;
  return kind in LOG_KINDS ? kind : null;
}
