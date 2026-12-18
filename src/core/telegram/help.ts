import { BotRuntime } from '../api/runtime';
import { BotCommand, BotRole } from '../api/types';
import { esc } from './html';

const SECTIONS: [BotCommand['accessLevel'], string][] = [['community', '👥 <b>PARA TODOS</b>'], ['club', '⭐ <b>CLUBINHO</b>'], ['admin', '👮 <b>ADMINISTRAÇÃO</b>']];

/** Ajuda montada a partir dos comandos ligados no banco. Os de administração só aparecem para administradores. */
export async function helpText(runtime: BotRuntime, role: BotRole | null): Promise<string> {
  const commands = (await runtime.commands()).filter((command) => command.isActive);
  const sections = SECTIONS.filter(([level]) => level !== 'admin' || role).map(([level, title]) => {
    const lines = commands.filter((command) => command.accessLevel === level).map((command) => `${command.commandTrigger} - ${esc(command.description ?? '')}`);
    return lines.length ? `${title}\n${lines.join('\n')}` : '';
  });
  return ['📚 <b>Lista de Comandos</b>', ...sections.filter(Boolean)].join('\n\n');
}
