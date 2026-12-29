import { BotRuntime } from '../api/runtime';
import { BotCommand, BotRole } from '../api/types';
import { esc } from './html';
import { button, keyboard } from './message';

const SECTIONS: [BotCommand['accessLevel'], string][] = [['community', '👥 <b>PARA TODOS</b>'], ['club', '⭐ <b>CLUBINHO</b>'], ['admin', '👮 <b>ADMINISTRAÇÃO</b>']];

export type CommandCategory = BotCommand['accessLevel'];

/** Uma linha por comando. Com mais de um módulo, cada um com o seu título, na ordem do painel. */
function commandLines(commands: BotCommand[]): string {
  const modules = [...new Set(commands.map((command) => command.moduleName ?? ''))];
  return modules.map((name) => [
    ...(name && modules.length > 1 ? [`<b>${esc(name)}</b>`] : []),
    ...commands.filter((command) => (command.moduleName ?? '') === name).map((command) => command.commandTrigger + (command.description ? ` - ${esc(command.description)}` : '')),
  ].join('\n')).join('\n\n');
}

/** Ajuda montada a partir dos comandos ligados e, num grupo, dos liberados ali. Os de administração só aparecem para administradores. */
export async function helpText(runtime: BotRuntime, role: BotRole | null, chatId?: number): Promise<string> {
  const commands = (await runtime.commands(chatId)).filter((command) => command.isActive);
  const sections = SECTIONS.filter(([level]) => level !== 'admin' || role).map(([level, title]) => {
    const lines = commandLines(commands.filter((command) => command.accessLevel === level));
    return lines && `${title}\n${lines}`;
  });
  return ['📚 <b>Lista de Comandos</b>', ...sections.filter(Boolean)].join('\n\n');
}

const plain = (title: string): string => title.replace(/<[^>]+>/g, '');

/** A mesma lista em menu: sem categoria, os botões; com categoria, os comandos dela. */
export async function commandMenu(runtime: BotRuntime, role: BotRole | null, chatId?: number, category?: CommandCategory) {
  const commands = (await runtime.commands(chatId)).filter((command) => command.isActive);
  const sections = SECTIONS.filter(([level]) => (level !== 'admin' || role) && commands.some((command) => command.accessLevel === level));
  const chosen = sections.find(([level]) => level === category);
  if (!chosen) {
    return {
      html: '📚 <b>Central de Comandos</b>\n\nEscolha uma categoria para ver os comandos disponíveis:',
      markup: keyboard(sections.map(([level, title]) => [button(plain(title), `cmd_${level}`)])),
    };
  }
  return { html: `${chosen[1]}\n\n${commandLines(commands.filter((command) => command.accessLevel === chosen[0]))}`, markup: keyboard([[button('⬅️ Voltar', 'cmd_menu')]]) };
}
