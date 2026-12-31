/** Contrato do domínio `fortme` (projeto openapi-fnbr). Mantenha em sincronia com FortmeTelegramContext e FortmeApiResponse. */
export interface FortmeRequestContext {
  botId: string;
  telegramUserId: number;
  telegramChatId: number;
  chatType: string;
  correlationId: string;
  telegramMessageId?: number;
  chatTitle?: string;
  chatUsername?: string;
  chatIsForum?: boolean;
  username?: string;
  displayName?: string;
  repliedMessageId?: number;
  repliedUserId?: number;
  repliedUserIsBot?: boolean;
  repliedUsername?: string;
  repliedDisplayName?: string;
  repliedText?: string;
  repliedAssetUrl?: string;
  telegramPhotoFileId?: string;
  telegramMediaType?: 'photo' | 'video' | 'animation';
  arguments?: string;
  callbackData?: string;
  isAddressed?: boolean;
}

export type ParseMode = 'HTML' | 'Markdown';
export interface ReplyMarkup { inline_keyboard: { text: string; callback_data?: string; url?: string; callback_game?: object; switch_inline_query?: string; style?: 'primary' | 'success' | 'danger' }[][] }
export type MediaKind = 'photo' | 'video' | 'animation' | 'document';

export interface FortmeResponse {
  /** `game`: um jogo do BotFather, sempre numa mensagem nova e pública. `widget`: sempre uma mensagem nova, no privado. O código vai em `text` e o que se lê embaixo, em `caption`. */
  type: 'text' | MediaKind | 'widget' | 'game' | 'temporary_message' | 'none';
  /** Botões: editar a mensagem (padrão), trocá-la por uma nova pública ou apagá-la. */
  action?: 'edit' | 'replace' | 'delete';
  text?: string;
  caption?: string;
  fileId?: string;
  fileUrl?: string;
  fileName?: string;
  gameShortName?: string;
  /** Altura do widget. */
  height?: number;
  replyToMessageId?: number;
  /** Em grupos, só a pessoa que usou o comando vê a mensagem. */
  ephemeral?: boolean;
  parseMode?: ParseMode;
  replyMarkup?: ReplyMarkup;
  callbackAnswer?: { text?: string; showAlert?: boolean };
  directMessages?: DirectMessage[];
}

export interface DirectMessage {
  chatId: number; threadId?: number; type?: 'text' | MediaKind; text?: string; fileId?: string; fileUrl?: string; parseMode?: ParseMode; replyMarkup?: ReplyMarkup;
}

export interface FortmeApiResponse {
  status: 'ok' | 'processing' | 'not_found' | 'error';
  jobId?: string;
  response?: FortmeResponse;
  error?: string;
  correlationId?: string;
}
