import type { MessageEntity } from 'telegraf/types';
import type { InlineKeyboardButton } from 'telegraf/types';

/** Formatos de `/api/v1/bot-runtime` (contrato no projeto openapi-fnbr, domínio bot-runtime). */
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
  reason: 'ok' | 'unknown' | 'disabled' | 'group_not_authorized' | 'club_only' | 'admin_only' | 'private_only' | 'not_addressed';
  responseText: string | null;
  responseMediaUrl: string | null;
  responseConfig?: CommandResponseConfig;
  customConfig: Record<string, unknown>;
  isCustom: boolean;
  /** Escolha do painel: num grupo, só quem enviou o comando vê a resposta. */
  isEphemeral: boolean;
  /** Outro bot do grupo tem o mesmo comando: só responde com o @. */
  isShared?: boolean;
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
  /** O que responder quando o status do bot impede esta pessoa de usá-lo. Uma API anterior não envia. */
  unavailableMessage?: string | null;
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
  /** Falta nos grupos guardados antes desta versão. */
  profileCheck?: { status: boolean; firstName: boolean; lastName: boolean; bio: boolean; words: string[]; action: 'ban' | 'mute' | 'notify' };
  permissions: Record<PermissionScope, PermissionSet>;
  punishments: {
    warnLimit: number; banType: 'permanente' | 'temporario'; banTimeHours: number;
    preWarnAction: 'nada' | 'silenciar_perm' | 'silenciar_temp'; preWarnTimeHours: number;
  };
  messages: Record<'welcome' | 'welcomeNight' | 'leave' | 'warn' | 'ban' | 'open' | 'close', string>;
  welcome: { status: boolean; deletePrevious: boolean; deleteNative: boolean; mediaType: 'photo' | 'video' | 'animation'; media: string };
  nightMode: { status: boolean; start: string; end: string };
  banVote: { status: boolean; minutes: number; votes: number };
  buttons: { text: string; url: string }[];
  topics: { id: number; name: string; status: 'open' | 'close' }[];
}

/** Estado que o bot guarda por grupo: o que está aberto, qual mensagem apagar depois. */
export interface CommunityState { closed?: boolean | null; nightActive?: boolean | null; closeMessageId?: number | null; welcomeMessageId?: number | null }

export interface Community {
  id: string; chatId: number; name: string; type: string; /** Modo de jogo cadastrado no painel. Falta nos grupos guardados antes desta versão. */ mode?: string | null; isForum: boolean; isVip: boolean; isEnabled: boolean;
  config: ModerationConfig; state: CommunityState;
}

type DeepPartial<T> = { [K in keyof T]?: T[K] extends unknown[] ? T[K] : T[K] extends object ? DeepPartial<T[K]> : T[K] };
export interface CommunityPatch {
  isEnabled?: boolean; status?: 'active' | 'kicked'; memberCount?: number; config?: DeepPartial<ModerationConfig>; state?: CommunityState;
}

export interface BotAdmin { id: number; user: Person; role: BotRole; groupId: string | null; groupName: string | null; createdAt: string }
export interface Channel { purpose: string; chatId: number; threadId: number | null }

/** Comando cadastrado, como a ajuda dos bots o apresenta. */
export interface BotCommand { id: number; moduleId: number; moduleName?: string; commandTrigger: string; description: string | null; accessLevel: 'community' | 'club' | 'admin'; isActive: boolean }

export type ActionType = 'ban' | 'mute' | 'warn';
export interface ActionRecord {
  id: string; type: ActionType; source: string; reason: string | null; status: string; groupId: string | null; groupName: string | null;
  moderator: string | null; expiresAt: string | null; createdAt: string;
}
export interface ActionOutcome { action: ActionRecord; warnCount: number; warnLimit: number; escalation: ActionRecord | null; chatIds: number[]; clubSuspended: boolean }
export interface NewAction {
  type: ActionType; user: TelegramUser; chatId?: number; moderatorId?: number;
  source: 'manual' | 'auto-warn' | 'auto-ban-blacklist' | 'auto-detection' | 'auto-ban-elsewhere' | 'rules' | 'vip-vote'; reason?: string; durationHours?: number;
}
/** Contagens de um minuto. Nunca o texto das mensagens. */
export interface MetricsBatch {
  batchId: string;
  groups: { chatId: number; day: string; hour: number; messages: number; joins: number; leaves: number }[];
  members: { chatId: number; userId: number; name: string; username?: string; day: string; messages: number; spacedMessages: number }[];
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
  messageHtml?: string; messageMarkup?: object | null;
}
export interface MemberState { userId: string; customTag: string | null; rulesAccepted: boolean; isMutedManually: boolean }
export interface BlacklistEntry { kind: 'url' | 'word'; pattern: string; reason: string | null; groupId: string | null }
export type MediaType = 'photo' | 'video' | 'animation' | 'sticker' | 'document' | 'audio' | 'voice';
export interface Extra { keyword: string; text: string | null; mediaType: MediaType | null; telegramFileId: string | null }
export interface Ticket {
  id: string; type: string; typeName: string; status: 'open' | 'in_progress' | 'closed'; user: Person; attendant: string | null; inviteLink: string | null;
  /** Links do grupo da equipe criados para este atendimento e ainda não revogados. */
  activeLinks?: string[];
  serviceChatId: number | null; serviceThreadId: number | null; serviceMessageId: number | null; createdAt: string; closedAt: string | null; botId?: string;
}

export interface Giveaway {
  id: string; number: number; title: string; type: string; value: string | null; description: string | null; cost: number;
  date: string | null; status: 'Ativo' | 'Finalizado' | 'Cancelado'; winnersCount: number; requiresSubscription: boolean;
  groupId: string; groupName: string; groupTelegramId: number; imageUrl: string | null; telegramFileId: string | null;
  telegramMessageId: number | null; drawnAt: string | null; createdAt: string; botId?: string | null;
  /** Como os ganhadores são escolhidos, numa frase. */
  chanceText?: string | null;
  participants: { id: string; telegramId: number | null; name: string; username: string | null; avatar: string | null; isWinner: boolean; position: number | null }[];
}

export interface OpenGiveaway {
  number: number; title: string; value: string | null; date: string | null; groupName: string; groupTelegramId: number; telegramMessageId: number;
  participants: number; hasJoined: boolean; canJoin: boolean; requiresSubscription: boolean; luck: string | null;
}

export interface Subscriber {
  id: string; telegramId: number | null; name: string; username: string | null; subscriptionId: number; monthlyAmount: number;
  status: 'Ativo' | 'Expirando' | 'Inativo'; startedAt: string; expiresAt: string; customTag: string | null;
  /** Punido agora: a assinatura continua, sem nenhum benefício. */
  isSuspended: boolean; benefits: ClubRights['benefits'];
}
/** Quem tem ou já teve o título do Clubinho. O Super Admin o tem sem assinar. */
export interface TitleHolder extends Pick<Subscriber, 'name' | 'customTag' | 'status' | 'isSuspended' | 'benefits'> { telegramId: number; isOwner: boolean }
export interface QuotaBalance { limit: number; used: number; reserved: number; available: number }
/** O que a pessoa pode fazer agora, já com o plano e as exceções dela. */
export interface ClubRights {
  /** Nulos para um Super Admin que não assina. */
  subscriptionId: number | null; expiresAt: string | null;
  planId: number; planName: string; cycleStart: string; renewsAt: string;
  benefits: Record<'acoesPromocionais' | 'tagCustomizada' | 'bypassSlowMode' | 'falarGrupoFechado' | 'opinarDecisoes' | 'divulgacao' | 'votarBan' | 'publicarCombos' | 'receberCards' | 'maisCards' | 'maisTrocas' | 'paginasAlbum' | 'seloPerfil' | 'capaJardim', boolean>;
  group: QuotaBalance; channel: QuotaBalance; isSuspended: boolean;
  /** Skins do Clube por mês no FortCards. Zero sem o benefício `receberCards`. */
  cardQuota: number;
  /** O que a pessoa tem agora, com os nomes escritos no painel. */
  perks?: { icon: string; name: string }[];
  /** Planos em ordem, quando a assinatura tem mais de um. */
  schedule?: { planName: string; until: string }[];
}
export interface ClubPlan { id: number; name: string; isDefault: boolean; monthlyPrice: number | null; groupQuota: number; channelQuota: number; cardQuota: number; cycleDays: number; benefits: ClubRights['benefits']; /** As quantidades do plano, como as pessoas leem. */ quotas?: string[] }
export interface Promotion {
  id: string; kind: 'group' | 'channel'; status: string; user: Person; chatId: number; messageId: number; groupName: string | null; caption: string | null;
  fileId: string | null; captionEntities: MessageEntity[]; reviewChatId: number | null; reviewThreadId: number | null; reviewMessageId: number | null;
  decidedBy: string | null; reason: string | null; publishedChatId: number | null; publishedMessageId: number | null; expiresAt: string | null; createdAt: string;
}
export interface ReserveResult {
  outcome: 'reserved' | 'duplicate' | 'not_official' | 'not_subscriber' | 'benefit_off' | 'not_in_plan' | 'no_balance'; promotionId: string | null; rights: ClubRights | null;
}
export interface BanVote {
  /** `report`: chamado aos administradores, sem pedido de votação e sem silenciar a pessoa. */
  id: string; kind: 'request' | 'report'; status: 'opening' | 'open' | 'executing' | 'approved' | 'failed' | 'expired' | 'vetoed' | 'cancelled'; chatId: number; groupName: string;
  author: Person; target: Person; messageId: number; text: string | null; required: number; count: number; voterIds: number[]; voters: Person[]; expiresAt: string;
  restricted: boolean; priorPermissions: object | null; releasable: boolean; topicChatId: number | null; topicThreadId: number | null; topicMessageId: number | null;
  closedBy: string | null; closeReason: string | null; notices: { telegramUserId: number; messageId: number }[];
}
export interface Payment {
  id: number; amount: number; months: number; startDate: string; endDate: string; paymentMethod: string; paidAt: string;
  planName?: string | null; isUpgrade?: boolean; isAutomatic?: boolean; planPending?: boolean; mpPaymentId?: string | null;
}
export interface MercadoPagoProfile {
  userId: string; fullName: string; cpfMasked: string; email: string | null; updatedAt: string;
}
export interface UpgradePeriod { months: number; days: number; price: number; endDate: string }
/** Plano mais caro nos meses já pagos: a validade não muda. Os campos de fora são os do período mais longo. */
export interface ClubUpgrade extends UpgradePeriod { planId: number; planName: string; monthlyPrice: number; periods: UpgradePeriod[] }
export interface UpgradeOrder { id: string; planId: number; planName: string; months: number; price: number; expiresAt: string }
export interface MercadoPagoMonthOption { months: number; totalPrice: number }
export interface MercadoPagoPlanOption {
  planId: number; planCode: string; planName: string; monthlyPrice: number; maxMonths: number;
  groupQuota: number; channelQuota: number; cycleDays: number; description: string;
  monthOptions: MercadoPagoMonthOption[];
}
export interface MercadoPagoChooseResult {
  paymentRecordId: string; mpPaymentId: string; amount: number; months: number; planId: number; planName: string;
  startDate: string; endDate: string; isAutomatic: boolean; isUpgrade?: boolean; subscriber: Subscriber;
}
export interface MercadoPagoSupportResult {
  paymentRecordId: string; mpPaymentId: string; amount: number; payerName: string | null; planPending: boolean;
  ticketCreated: boolean; ticket: Ticket; supportBotId: string; supportBotUsername: string;
}
export interface MercadoPagoNotifyPayload {
  paymentRecordId: string; mpPaymentId: string; amount: number; payerName: string; payerCpf: string | null;
  user: { id: string; telegramId: number; name: string; username: string | null };
  options: MercadoPagoPlanOption[];
  /** Planos maiores que o valor recebido cobre. Ausente numa API anterior. */
  upgrades?: ClubUpgrade[];
}
export interface MercadoPagoUnmatchedPayload {
  paymentRecordId: string; mpPaymentId: string; amount: number; status: 'unmatched' | 'ambiguous' | 'refunded';
  payerName: string | null; payerCpf: string | null; payerEmail: string | null; payerBank?: string | null; endToEndId?: string | null;
}
export interface CashConfig { baseValue: number; rafflePercent: number; communityPercent: number; pixKey: string | null; pixHolder: string | null }

/** Pacote de emojis premium do Telegram. Sem `setName`, emojis que não dizem de qual pacote são. */
export interface CustomEmojiPack {
  setName: string | null;
  setTitle: string | null;
  items: { id: string; emoji: string; title?: string; format: 'static' | 'animated' | 'video' }[];
}
