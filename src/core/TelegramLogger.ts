import { config } from '../config/env';
import { configRepository } from './repositories/ConfigRepository';

export interface LogMessage {
  botId: string;
  error: Error | string;
  context?: any;
  logCategory?: string; 
}

export class TelegramLogger {
  private static readonly LOGGER_BOT_TOKEN = config.LOGGER_BOT_TOKEN;

  /**
   * Busca dinamicamente os IDs do grupo e do tópico de destino a partir da configuração JSON.
   */
  private static async getLogDestination(logCategory: string = 'Erros'): Promise<{ chatId: string; topicId?: string } | null> {
    try {
      // 1. Busca a configuração de logs usando o repositório (separação de conceitos)
      const logsConfig = await configRepository.getLogSettings('guardaoi');
      
      if (!logsConfig || !logsConfig.id) return null;

      const chatId = logsConfig.id.toString();
      let topicId: string | undefined;

      // 2. Encontra o ID do tópico específico pelo nome da categoria (ex: "Erros")
      if (logsConfig.topic) {
        for (const key in logsConfig.topic) {
          if (logsConfig.topic[key].name === logCategory && logsConfig.topic[key].status === 'open') {
            topicId = logsConfig.topic[key].id.toString();
            break;
          }
        }
      }

      return { chatId, topicId };
    } catch (dbError) {
      console.error('[TelegramLogger] Falha ao buscar ou analisar o destino do log:', dbError);
      return null;
    }
  }

  /**
   * Formata o erro e envia uma requisição HTTP direta para a API do Telegram.
   * Este método roda em background para não bloquear a resposta do Gateway.
   */
  public static async sendErrorLog(log: LogMessage): Promise<void> {
    if (!this.LOGGER_BOT_TOKEN) {
      console.warn('[TelegramLogger] LOGGER_BOT_TOKEN não está configurado no .env.');
      return;
    }

    // Passamos a categoria para buscar o tópico correto (Padrão: 'Erros')
    const destination = await this.getLogDestination(log.logCategory || 'Erros');
    
    if (!destination) {
      console.warn('[TelegramLogger] Nenhum destino configurado para os logs.');
      return;
    }

    // Extração segura das mensagens de erro
    const errorMessage = log.error instanceof Error ? log.error.message : log.error;
    const stackTrace = log.error instanceof Error ? log.error.stack : 'Sem stack trace';
    
    const text = `🚨 *ERRO NO BOT* 🚨\n\n` +
                 `*Bot:* \`${log.botId}\`\n` +
                 `*Contexto:* \`${JSON.stringify(log.context || {}).substring(0, 100)}\`\n\n` +
                 `*Mensagem:* ${errorMessage}\n\n` +
                 `*Detalhes:*\n\`\`\`javascript\n${stackTrace?.substring(0, 500)}\n\`\`\``;

    const payload: any = {
      chat_id: destination.chatId,
      text: text,
      parse_mode: 'Markdown'
    };

    if (destination.topicId) {
      payload.message_thread_id = destination.topicId;
    }

    try {
      // Chamada HTTP direta para evitar instanciar um Telegraf inteiro
      const response = await fetch(`https://api.telegram.org/bot${this.LOGGER_BOT_TOKEN}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      if (!response.ok) {
        const errorData = await response.text();
        console.error(`[TelegramLogger] A API do Telegram rejeitou a mensagem de log:`, errorData);
      }
    } catch (networkError) {
      // Falhas de rede devem ser isoladas do fluxo principal da aplicação
      console.error(`[TelegramLogger] Erro de rede ao enviar log:`, networkError);
    }
  }
}