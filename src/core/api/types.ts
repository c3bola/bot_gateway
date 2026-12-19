import type { InlineKeyboardButton } from 'telegraf/types';

/** Formatos de `/api/v1/bot-runtime` (contrato em fnbr-api/src/openapi, domínio bot-runtime). */
export type BotRole = 'owner' | 'admin' | 'moderator';

export interface TelegramUser { id: number; firstName?: string; lastName?: string; username?: string; photoUrl?: string }
export interface TelegramChat { id: number; title?: string; type: string; username?: string; isForum?: boolean; memberCount?: number }
/** Pessoa como a API devolve. */
export interface Person { id: string; telegramId: number | null; name: string; username: string | null; avatar: string | null }

export interface CommandResponseButton {
  text: string;
  type: 'callback' | 'url';
  value: string;
  color?: 'default' | 'primary' | 'success' | 'danger';
  row?: number;
}

export interface CommandResponseConfig {
  text?: string | null;
  mediaUrl?: string | null;
  textEnabled?: boolean;
  imageEnabled?: boolean;
  imageMode?: 'default' | 'fabric' | 'fixed';
  fabricTemplateCode?: string | null;
  buttonsEnabled?: boolean;
  buttonsMode?: 'append' | 'replace';
  buttons?: CommandResponseButton[];
}

export interface CommandAccess {
  trigger: string;
  allowed: boolean;
  reason: 'ok' | 'unknown' | 'disabled' | 'group_not_authorized' | 'club_only' | 'admin_only';
  responseText: string | null;
  responseMediaUrl: string | null;
  responseConfig?: CommandResponseConfig;
  customConfig: Record<string, unknown>;
  isCustom: boolean;
  /** Aviso escrito no painel para o bloqueio neste grupo. Nulo: o bot fica em silêncio. */
  blockMessage?: string | null;
}

/** Resposta composta pela API, pronta para enviar. */
export interface CommandResponse {
  text: string;
  mediaUrl: string | null;
  buttons: InlineKeyboardButton[][];
  origin: 'group' | 'command' | 'default';
  /** O que impediu o uso do texto do painel. */
  issues: string[];
}

export interface BotContext {
  userId: string;
  userStatus: 'active' | 'suspended' | 'banned';
  communityId: string | null;
  communityName: string | null;
  communityStatus: string | null;
  isVipCommunity: boolean;
  isEnabled: boolean;
  role: BotRole | null;
  isSubscriber: boolean;
  command: CommandAccess | null;
}

export interface PermissionSet {
  sendMessages: boolean; sendMedia: boolean; sendStickers: boolean; sendPolls: boolean;
  embedLinks: boolean; addUsers: boolean; pinMessages: boolean; changeInfo: boolean;
}
export type PermissionScope = 'general' | 'newMembers' | 'nightMode' | 'restricted';
export type DetectionScript = 'russian' | 'arabic' | 'oriental';

export interface ModerationConfig {
  rulesCheck: { status: boolean; action: 'mute' | 'none' };
  gifs: { status: boolean; count: number; time: number };
  autoDetection: Record<DetectionScript, { status: boolean }> & { globalAction: 'ban' | 'mute' | 'delete' };
  permissions: Record<PermissionScope, PermissionSet>;
  punishments: {
    warnLimit: number; banType: 'permanente' | 'temporario'; banTimeHours: number;
    preWarnAction: 'nada' | 'silenciar_perm' | 'silenciar_temp'; preWarnTimeHours: number;
  };
  messages: Record<'welcome' | 'welcomeNight' | 'leave' | 'warn' | 'ban' | 'open' | 'close', string>;
  welcome: { status: boolean; deletePrevious: boolean };
  nightMode: { status: boolean; start: string; end: string };
  buttons: { text: string; url: string }[];
  topics: { id: number; name: string; status: 'open' | 'close' }[];
}

/** Estado que o bot guarda por grupo: o que está aberto, qual mensagem apagar depois. */
export interface CommunityState { closed?: boolean | null; nightActive?: boolean | null; closeMessageId?: number | null; welcomeMessageId?: number | null }

export interface Community {
  id: string; chatId: number; name: string; type: string; isForum: boolean; isVip: boolean; isEnabled: boolean;
  config: ModerationConfig; state: CommunityState;
}

type DeepPartial<T> = { [K in keyof T]?: T[K] extends unknown[] ? T[K] : T[K] extends object ? DeepPartial<T[K]> : T[K] };
export interface CommunityPatch {
  isEnabled?: boolean; status?: 'active' | 'kicked'; memberCount?: number; config?: DeepPartial<ModerationConfig>; state?: CommunityState;
}

export interface BotAdmin { id: number; user: Person; role: BotRole; groupId: string | null; groupName: string | null; createdAt: string }
export interface Channel { purpose: string; chatId: number; threadId: number | null }

/** Comando cadastrado, como a ajuda dos bots o apresenta. */
export interface BotCommand { id: number; moduleId: number; commandTrigger: string; description: string | null; accessLevel: 'community' | 'club' | 'admin'; isActive: boolean }

export type ActionType = 'ban' | 'mute' | 'warn';
export interface ActionRecord {
  id: string; type: ActionType; source: string; reason: string | null; status: string; groupId: string | null; groupName: string | null;
  moderator: string | null; expiresAt: string | null; createdAt: string;
}
export interface ActionOutcome { action: ActionRecord; warnCount: number; warnLimit: number; escalation: ActionRecord | null }
export interface NewAction {
  type: ActionType; user: TelegramUser; chatId?: number; moderatorId?: number;
  source: 'manual' | 'auto-warn' | 'auto-ban-blacklist' | 'auto-detection' | 'auto-ban-elsewhere' | 'rules'; reason?: string; durationHours?: number;
}
export interface PresenceReport {
  source: 'event' | 'check'; at: string; presence?: 'present' | 'absent'; botStatus?: string | null; rights?: Record<string, boolean>;
  memberCount?: number | null; error?: string | null;
}
export interface MembershipReport {
  telegramUserId: number; chatId: number; status: 'active' | 'left' | 'kicked' | 'unknown'; firstName?: string; lastName?: string; username?: string;
}
export interface BotEvent {
  kind: string; outcome?: 'info' | 'requested' | 'applied' | 'failed' | 'reverted' | 'pending'; summary: string;
  chatId?: number | null; actorId?: number | null; targetId?: number | null; reference?: string | null;
  delivery: 'delivered' | 'no_channel' | 'failed' | 'skipped';
  destinationChatId?: number | null; destinationThreadId?: number | null; destinationMessageId?: number | null; deliveryError?: string | null;
}
export interface MemberState { userId: string; customTag: string | null; rulesAccepted: boolean; isMutedManually: boolean }
export interface BlacklistEntry { kind: 'url' | 'word'; pattern: string; reason: string | null; groupId: string | null }
export type MediaType = 'photo' | 'video' | 'animation' | 'sticker' | 'document' | 'audio' | 'voice';
export interface Extra { keyword: string; text: string | null; mediaType: MediaType | null; telegramFileId: string | null }
export interface Partner { id: number; user: Person; name: string; description: string | null; inviteLink: string | null; posts: number; createdAt: string }
export interface Ticket {
  id: string; type: string; typeName: string; status: 'open' | 'in_progress' | 'closed'; user: Person; attendant: string | null; inviteLink: string | null;
  serviceChatId: number | null; serviceThreadId: number | null; serviceMessageId: number | null; createdAt: string; closedAt: string | null; botId?: string;
}

export interface Giveaway {
  id: string; number: number; title: string; type: string; value: string | null; description: string | null; cost: number;
  date: string | null; status: 'Ativo' | 'Finalizado' | 'Cancelado'; winnersCount: number; requiresSubscription: boolean;
  groupId: string; groupName: string; groupTelegramId: number; imageUrl: string | null; telegramFileId: string | null;
  telegramMessageId: number | null; drawnAt: string | null; createdAt: string; botId?: string | null;
  participants: { id: string; telegramId: number | null; name: string; username: string | null; avatar: string | null; isWinner: boolean; position: number | null }[];
}

export interface Subscriber {
  id: string; telegramId: number | null; name: string; username: string | null; subscriptionId: number; monthlyAmount: number;
  status: 'Ativo' | 'Expirando' | 'Inativo'; startedAt: string; expiresAt: string; customTag: string | null;
}
export interface Payment { id: number; amount: number; months: number; startDate: string; endDate: string; paymentMethod: string; paidAt: string }
export interface CashMonth {
  month: string; subscribers: number; income: number; raffleIncome: number; raffleCosts: number; raffleBalance: number; communityIncome: number;
}
/** Sem papel na equipe, a API não envia a parte da comunidade nem os totais. */
export type CashReport = { audience: 'staff'; months: CashMonth[]; total: CashMonth }
  | { audience: 'member'; months: Omit<CashMonth, 'income' | 'communityIncome'>[] };
export interface CashConfig { baseValue: number; rafflePercent: number; communityPercent: number; pixKey: string | null; pixHolder: string | null }
