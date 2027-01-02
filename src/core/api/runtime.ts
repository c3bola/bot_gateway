import type { InlineKeyboardButton } from 'telegraf/types';
import { userTag } from '../telegram/html';
import { cached, forget } from '../cache';
import { ApiError, apiRequest } from './client';
import {
  CustomEmojiPack, ActionOutcome, ActionRecord, ActionType, BanVote, BlacklistEntry, BotAdmin, BotCommand, BotContext, BotRole, BotEvent, CashConfig, CommandResponse, Channel, ClubPlan, ClubUpgrade, UpgradeOrder, ClubRights, Community, CommunityPatch,
  Extra, Giveaway, OpenGiveaway, MembershipReport, MemberState, MetricsBatch, MercadoPagoChooseResult, MercadoPagoProfile, MercadoPagoSupportResult, NewAction, Person, Payment, PresenceReport, Promotion, ReserveResult, Subscriber, TitleHolder, TelegramChat, TelegramUser, Ticket,
} from './types';

const query = (values: Record<string, string | number | undefined>): string => {
  const entries = Object.entries(values).filter(([, value]) => value !== undefined).map(([key, value]) => [key, String(value)]);
  return entries.length ? `?${new URLSearchParams(entries)}` : '';
};

/** 404 é resposta válida em consultas como "há atendimento aberto?". */
const orNull = <T>(request: Promise<T>): Promise<T | null> => request.catch((error) => {
  if (error instanceof ApiError && error.status === 404) return null;
  throw error;
});

export type CacheScope = 'communities' | 'admins' | 'channels' | 'commands' | 'blacklist' | 'extras' | 'blocked';
const ALL_SCOPES: CacheScope[] = ['communities', 'admins', 'channels', 'commands', 'blacklist', 'extras', 'blocked'];

/** Operações da API feitas em nome de um bot. Regras e dados ficam lá; aqui há apenas cache de leitura. */
export class BotRuntime {
  /** Uma cópia roda o mesmo código, mas deixa as rotinas da comunidade (assinaturas) com o bot original. */
  constructor(readonly botId: string, readonly isCopy = false) {}

  context(user: TelegramUser, chat?: TelegramChat, command?: string, isAddressed?: boolean): Promise<BotContext> {
    return this.call('POST', '/context', { user, chat, command, isAddressed });
  }

  /** Papel e permissão no grupo onde a ação vale, para botões usados em outro chat. */
  authorize(userId: number, chatId: number | undefined, command: string): Promise<{ allowed: boolean; reason: string; role: BotRole | null }> {
    return this.call('POST', '/authorize', { userId, chatId, command });
  }

  recordEvent(event: BotEvent): Promise<void> {
    return this.call('POST', '/events', event);
  }

  reportMetrics(batch: MetricsBatch): Promise<{ accepted: boolean }> {
    return this.call('POST', '/metrics', batch);
  }

  // ---- Presença do bot e das pessoas ----
  knownChats(): Promise<{ chatId: number; presence: 'present' | 'absent' | 'unknown' }[]> {
    return this.call('GET', '/presence');
  }

  /** Grupos e canais bloqueados no painel. Sem resposta da API ninguém é tratado como bloqueado. */
  async isBlocked(chatId: number): Promise<boolean> {
    const chats = await cached(this.key('blocked'), 600, () => this.call<number[]>('GET', '/blocked-chats')).catch((): number[] => []);
    return chats.includes(chatId);
  }

  reportPresence(chatId: number, report: PresenceReport): Promise<{ applied: boolean; presence: string }> {
    return this.call('PUT', `/communities/${chatId}/presence`, report);
  }

  pendingMemberships(limit: number): Promise<{ telegramUserId: number; chatId: number }[]> {
    return this.call('GET', `/memberships/pending${query({ limit })}`);
  }

  reportMemberships(items: MembershipReport[]): Promise<{ updated: number }> {
    return this.call('POST', '/memberships/report', { items });
  }

  // ---- Comunidades, administradores e canais ----
  /** Grupos em que o bot está ligado. */
  async communities(): Promise<Community[]> {
    const communities = await cached<Community[]>(this.key('communities'), 600, () => this.call('GET', '/communities'));
    for (const { chatId, mode } of communities) this.modes.set(chatId, mode ?? null);
    return communities;
  }

  /** Modo de cada grupo já lido: os textos dos logs são montados sem esperar por nada. */
  private readonly modes = new Map<number, string | null>();
  /** A hashtag de uma pessoa nos logs, com as letras do modo do grupo. */
  userTag(userId: number | string | null | undefined, chatId?: number | null): string {
    return userTag(userId, chatId ? this.modes.get(chatId) : null);
  }

  /** Grupos da comunidade. Canais e grupos da equipe (atendimento e logs) ficam de fora de ações em massa como `/close all`. */
  async groups(): Promise<Community[]> {
    const staffChats = new Set((await this.channels()).filter((channel) => /^(ticket:|log)/.test(channel.purpose)).map((channel) => channel.chatId));
    return (await this.communities()).filter((group) => group.type !== 'channel' && !staffChats.has(group.chatId));
  }

  async community(chatId: number): Promise<Community | undefined> {
    return (await this.communities()).find((item) => item.chatId === chatId);
  }

  registerCommunity(chat: TelegramChat): Promise<Community> {
    return this.change('communities', 'PUT', `/communities/${chat.id}`, chat);
  }

  updateCommunity(chatId: number, changes: CommunityPatch): Promise<Community> {
    return this.change('communities', 'PATCH', `/communities/${chatId}`, changes);
  }

  forgetCommunities(): Promise<void> {
    return forget(this.key('communities'));
  }

  async forget(...scopes: CacheScope[]): Promise<void> {
    const targets = scopes.length ? scopes : ALL_SCOPES;
    await Promise.all(targets.map((scope) => forget(this.key(scope))));
  }

  admins(): Promise<BotAdmin[]> {
    return cached(this.key('admins'), 60, () => this.call('GET', '/admins'));
  }

  /** Papel da pessoa no grupo informado; papéis sem grupo valem em todos. */
  async role(telegramUserId: number, communityId?: string): Promise<BotRole | null> {
    const roles = (await this.admins()).filter((admin) => admin.user.telegramId === telegramUserId && (!admin.groupId || admin.groupId === communityId));
    return (['owner', 'admin', 'moderator'] as const).find((role) => roles.some((admin) => admin.role === role)) ?? null;
  }

  addAdmin(user: TelegramUser, role: BotRole, requestedBy: number, chatId?: number): Promise<BotAdmin> {
    return this.change('admins', 'POST', '/admins', { user, role, requestedBy, chatId });
  }

  removeAdmin(telegramUserId: number, requestedBy: number): Promise<void> {
    return this.change('admins', 'DELETE', `/admins/${telegramUserId}${query({ requestedBy })}`);
  }

  channels(): Promise<Channel[]> {
    return cached(this.key('channels'), 300, () => this.call('GET', '/channels'));
  }

  async channel(...purposes: string[]): Promise<Channel | undefined> {
    const channels = await this.channels();
    return purposes.map((purpose) => channels.find((item) => item.purpose === purpose)).find(Boolean);
  }

  saveChannel(purpose: string, chatId: number, threadId?: number): Promise<Channel> {
    return this.change('channels', 'PUT', `/channels/${encodeURIComponent(purpose)}`, { chatId, threadId: threadId ?? null });
  }

  /** Tópico que o bot viu num grupo, para o painel oferecê-lo como destino. */
  seenTopic(topic: { chatId: number; threadId: number; name: string; isClosed?: boolean; isOriginal?: boolean }): Promise<void> {
    return this.call('PUT', '/topics', topic);
  }

  /** Com `chatId`, só os comandos liberados naquele grupo. */
  commands(chatId?: number): Promise<BotCommand[]> {
    if (chatId !== undefined) return this.call('GET', `/commands${query({ chatId })}`);
    return cached(this.key('commands'), 60, () => this.call('GET', '/commands'));
  }

  // ---- Moderação ----
  punish(action: NewAction): Promise<ActionOutcome> {
    return this.call('POST', '/moderation', action);
  }

  /** Denúncia entre dois assinantes: a API decide se é o caso e grava o silêncio dos dois. */
  clubConflict(author: TelegramUser, target: TelegramUser, chatId: number): Promise<{ isConflict: boolean; outcomes: ActionOutcome[] }> {
    return this.call('POST', '/club-conflicts', { author, target, chatId });
  }

  revoke(type: ActionType, userId: number, moderatorId?: number, chatId?: number): Promise<{ revoked: number }> {
    return this.call('POST', '/moderation/revoke', { type, userId, moderatorId, chatId });
  }

  expiredActions(): Promise<{ id: string; type: 'ban' | 'mute'; telegramUserId: number; chatIds: number[] }[]> {
    return this.call('POST', '/moderation/expired');
  }

  moderationStatus(telegramUserId: number): Promise<{ user: Person | null; actions: ActionRecord[]; globalChatIds: { ban: number[]; mute: number[] } }> {
    return this.call('GET', `/moderation/members/${telegramUserId}`);
  }

  actionByLog(messageId: number): Promise<{ action: ActionRecord; user: Person } | null> {
    return orNull(this.call('GET', `/moderation/logs/${messageId}`));
  }

  updateAction(actionId: string, changes: { reason?: string; logChatId?: number; logMessageId?: number; executionError?: string }): Promise<ActionRecord> {
    return this.call('PATCH', `/moderation/${actionId}`, changes);
  }

  updateMember(telegramUserId: number, changes: {
    chatId: number; customTag?: string | null; rulesAccepted?: boolean; status?: 'active' | 'left' | 'kicked'; firstName?: string; lastName?: string; username?: string;
  }): Promise<MemberState> {
    return this.call('PATCH', `/members/${telegramUserId}`, changes);
  }

  blacklist(): Promise<BlacklistEntry[]> {
    return cached(this.key('blacklist'), 300, () => this.call('GET', '/blacklist'));
  }

  block(pattern: string, requestedBy: number, reason?: string): Promise<BlacklistEntry> {
    return this.change('blacklist', 'POST', '/blacklist', { pattern, requestedBy, reason, kind: 'url' });
  }

  unblock(pattern: string): Promise<void> {
    return this.change('blacklist', 'DELETE', `/blacklist${query({ pattern })}`);
  }

  scheduleDeletion(chatId: number, messageId: number, delaySeconds: number, kind: 'gif' | 'notice', userId?: number): Promise<{ recentCount: number }> {
    return this.call('POST', '/cleanup', { chatId, messageId, delaySeconds, kind, userId });
  }

  dueDeletions(): Promise<{ chatId: number; messageId: number; kind?: 'gif' | 'notice' }[]> {
    return this.call('POST', '/cleanup/due');
  }

  // ---- Respostas rápidas e atendimento ----
  extras(): Promise<Extra[]> {
    return cached(this.key('extras'), 300, () => this.call('GET', '/extras'));
  }

  saveExtra(keyword: string, extra: Omit<Extra, 'keyword'>): Promise<Extra> {
    return this.change('extras', 'PUT', `/extras/${encodeURIComponent(keyword)}`, extra);
  }

  deleteExtra(keyword: string): Promise<void> {
    return this.change('extras', 'DELETE', `/extras/${encodeURIComponent(keyword)}`);
  }

  openTicket(user: TelegramUser, type: string): Promise<{ created: boolean; ticket: Ticket; channel: Channel | null }> {
    return this.call('POST', '/tickets', { user, type });
  }

  findTicket(filter: { userId?: number; serviceMessageId?: number; ticketId?: string }): Promise<Ticket | null> {
    return orNull(this.call('GET', `/tickets/open${query(filter)}`));
  }

  updateTicket(id: string, changes: {
    status?: 'in_progress' | 'closed'; attendantId?: number; inviteLink?: string; serviceChatId?: number; serviceThreadId?: number | null; serviceMessageId?: number;
  }): Promise<Ticket> {
    return this.call('PATCH', `/tickets/${encodeURIComponent(id)}`, changes);
  }

  addTicketMessage(id: string, message: { authorId: number; fromStaff: boolean; text?: string; serviceMessageId?: number }): Promise<void> {
    return this.call('POST', `/tickets/${encodeURIComponent(id)}/messages`, message);
  }

  /** Links do grupo da equipe que o Telegram confirmou como revogados. */
  invitesRevoked(links: string[]): Promise<void> {
    return this.call('POST', '/tickets/invites/revoked', { links });
  }

  /** A boas-vindas no grupo da equipe marca de onde a conversa do ticket começa. */
  ticketJoined(id: string, chatId: number, messageId: number): Promise<void> {
    return this.call('POST', `/tickets/${encodeURIComponent(id)}/joined`, { chatId, messageId });
  }

  supportChatLeft(chatId: number, userId: number): Promise<void> {
    return this.call('POST', '/support-chat/left', { chatId, userId });
  }

  /** A API só guarda enquanto alguém com ticket está no grupo. */
  supportChatMessage(message: { chatId: number; messageId: number; threadId?: number | null; author: TelegramUser; text?: string | null; mediaType?: string | null; date: number }): Promise<{ recorded: boolean }> {
    return this.call('POST', '/support-chat/messages', message);
  }

  // ---- Sorteios e Clubinho ----
  giveaways(status?: Giveaway['status'], chatId?: number): Promise<Giveaway[]> {
    return this.call('GET', `/giveaways${query({ status, chatId })}`);
  }

  createGiveaway(input: {
    chatId: number; requestedBy: number; title: string; type?: string; value?: string; description?: string; date?: string;
    winnersCount?: number; requiresSubscription?: boolean; telegramFileId?: string;
  }): Promise<Giveaway> {
    return this.call('POST', '/giveaways', input);
  }

  importGiveaway(input: { chatId: number; requestedBy: number; title: string; drawnAt?: string; participants: TelegramUser[]; winnerIds: number[] }): Promise<Giveaway> {
    return this.call('POST', '/giveaways/import', input);
  }

  /** `reference`: UUID, número do sorteio ou `m<messageId>`. */
  giveaway(reference: string | number): Promise<Giveaway> {
    return this.call('GET', `/giveaways/${encodeURIComponent(reference)}`);
  }

  updateGiveaway(reference: string | number, changes: { cost?: number; telegramMessageId?: number; telegramFileId?: string }): Promise<Giveaway> {
    return this.call('PATCH', `/giveaways/${encodeURIComponent(reference)}`, changes);
  }

  joinGiveaway(reference: string | number, user: TelegramUser): Promise<{ result: 'joined' | 'already_joined' | 'closed' | 'subscription_required'; total: number; luck?: string | null }> {
    return this.call('POST', `/giveaways/${encodeURIComponent(reference)}/entries`, { user });
  }

  /** As ações abertas nos grupos da comunidade, com a situação e a chance desta pessoa, e o que ela já ganhou. */
  personGiveaways(telegramUserId: number): Promise<{ open: OpenGiveaway[]; wins: { title: string; drawnAt: string }[] }> {
    return this.call('GET', `/members/${telegramUserId}/giveaways`);
  }

  drawGiveaway(reference: string | number, winnersCount?: number): Promise<Giveaway> {
    return this.call('POST', `/giveaways/${encodeURIComponent(reference)}/draw`, { winnersCount });
  }

  cancelGiveaway(reference: string | number): Promise<Giveaway> {
    return this.call('POST', `/giveaways/${encodeURIComponent(reference)}/cancel`);
  }

  subscribers(status?: Subscriber['status']): Promise<Subscriber[]> {
    return this.call('GET', `/subscribers${query({ status })}`);
  }

  registerPayment(input: {
    user: TelegramUser; requestedBy: number; amount?: number; months?: number; startDate?: string; endDate?: string; receiptFileId?: string; receiptUniqueId?: string;
  }): Promise<Subscriber> {
    return this.call('POST', '/subscriptions/payments', input);
  }

  payments(userId: number): Promise<Payment[]> {
    return this.call('GET', `/subscriptions/payments${query({ userId })}`);
  }

  cancelSubscription(userId: number, reason?: string): Promise<Subscriber> {
    return this.call('POST', '/subscriptions/cancel', { userId, reason });
  }

  dailySubscriptions(): Promise<{ expiring: Subscriber[]; expired: Subscriber[] }> {
    return this.call('POST', '/subscriptions/daily');
  }

  ackSubscription(subscriptionId: number, event: 'expiry_notified' | 'access_revoked'): Promise<void> {
    return this.call('POST', '/subscriptions/ack', { subscriptionId, event });
  }

  saveClubTag(userId: number, tag: string): Promise<{ customTag: string | null }> {
    return this.call('PUT', '/subscriptions/tag', { userId, tag });
  }

  titleHolders(): Promise<TitleHolder[]> {
    return this.call('GET', '/club/title-holders');
  }

  clubPlans(): Promise<ClubPlan[]> {
    return this.call('GET', '/club/plans');
  }

  /** Nulo para quem não tem assinatura vigente. */
  async clubRights(telegramUserId: number): Promise<ClubRights | null> {
    return (await orNull(this.call<{ rights: ClubRights | null }>('GET', `/club/rights/${telegramUserId}`)))?.rights ?? null;
  }

  /** Planos maiores, quanto custa cada quantidade de meses e o pedido que espera o Pix. Vazio para quem não assina. */
  async clubUpgrades(telegramUserId: number): Promise<{ upgrades: ClubUpgrade[]; order: UpgradeOrder | null }> {
    return await orNull(this.call<{ upgrades: ClubUpgrade[]; order: UpgradeOrder | null }>('GET', `/club/upgrades/${telegramUserId}`)) ?? { upgrades: [], order: null };
  }

  /** Trava o valor por alguns dias; o Pix nesse valor confirma o upgrade sozinho. */
  orderClubUpgrade(telegramUserId: number, planId: number, months: number): Promise<UpgradeOrder> {
    return this.call('POST', `/club/upgrades/${telegramUserId}`, { planId, months });
  }

  cancelClubUpgrade(telegramUserId: number): Promise<{ cancelled: boolean }> {
    return this.call('DELETE', `/club/upgrades/${telegramUserId}`);
  }

  // ---- Divulgações ----
  reserveGroupPromotion(input: { user: TelegramUser; chatId: number; messageId: number; caption: string }): Promise<ReserveResult> {
    return this.call('POST', '/promotions/group', input);
  }

  reserveChannelPromotion(input: {
    user: TelegramUser; chatId: number; messageId: number; caption: string; fileId: string; captionEntities: object[];
  }): Promise<ReserveResult> {
    return this.call('POST', '/promotions/channel', input);
  }

  reviewPromotion(id: string, review: { chatId: number; threadId: number | null; messageId: number }): Promise<Promotion> {
    return this.call('PUT', `/promotions/${id}/review`, review);
  }

  finishPromotion(id: string, input: {
    result: 'consumed' | 'failed' | 'uncertain'; chatId?: number; messageId?: number; reason?: string | null; checkedBy?: number;
  }): Promise<Promotion> {
    return this.call('POST', `/promotions/${id}/finish`, input);
  }

  approvePromotion(id: string, reviewerId: number): Promise<{ eligible: boolean; promotion: Promotion }> {
    return this.call('POST', `/promotions/${id}/approve`, { reviewerId });
  }

  rejectPromotion(id: string, reviewerId: number, reason: string): Promise<{ promotion: Promotion; ticketId: string; ticketCreated: boolean }> {
    return this.call('POST', `/promotions/${id}/reject`, { reviewerId, reason });
  }

  duePromotions(): Promise<{ pins: Promotion[]; uncertain: Promotion[]; expired: Promotion[] }> {
    return this.call('POST', '/promotions/due');
  }

  // ---- Votação de banimento ----
  createBanVote(input: { author: TelegramUser; target: TelegramUser; chatId: number; messageId: number; text: string | null; kind?: BanVote['kind'] }): Promise<{ isNew: boolean; vote: BanVote; voterIds: number[] }> {
    return this.call('POST', '/ban-votes', input);
  }

  updateBanVote(id: string, changes: {
    topic?: { chatId: number; threadId: number | null; messageId: number }; restricted?: boolean; priorPermissions?: object | null; open?: boolean;
    notices?: { telegramUserId: number; messageId?: number; error?: string }[];
  }): Promise<BanVote> {
    return this.call('PATCH', `/ban-votes/${id}`, changes);
  }

  voteForBan(id: string, user: TelegramUser): Promise<{ counted: boolean; isReady: boolean; vote: BanVote }> {
    return this.call('POST', `/ban-votes/${id}/ballots`, { user });
  }

  executeBanVote(id: string, presentIds: number[]): Promise<{ execute: boolean; vote: BanVote }> {
    return this.call('POST', `/ban-votes/${id}/execute`, { presentIds });
  }

  closeBanVote(id: string, outcome: {
    status: 'approved' | 'failed' | 'expired' | 'vetoed' | 'cancelled'; reason?: string; actionId?: string; moderatorId?: number; requesterId?: number;
  }): Promise<BanVote> {
    return this.call('POST', `/ban-votes/${id}/close`, outcome);
  }

  banVoteRestored(id: string): Promise<void> {
    return this.call('POST', `/ban-votes/${id}/restored`);
  }

  dueBanVotes(): Promise<{ step: 'abort' | 'execute' | 'expire' | 'disable' | 'restore'; vote: BanVote }[]> {
    return this.call('POST', '/ban-votes/due');
  }

  /** Resposta de um comando com o texto do grupo, do painel ou nativo. Os valores já vão escapados. */
  response(command: string, input: { variant?: string; chatId?: number; values: Record<string, string | number>; suffix?: string }): Promise<CommandResponse> {
    return this.call('POST', `/commands/${encodeURIComponent(command)}/response`, input);
  }

  /** O regulamento publicado no painel. Nulo enquanto não há nenhum. */
  rules(): Promise<{ text: string; buttons: InlineKeyboardButton[][] } | null> {
    return orNull(this.call<{ text: string; buttons: InlineKeyboardButton[][] }>('GET', '/rules'));
  }

  cashConfig(): Promise<CashConfig> {
    return this.call('GET', '/cash/config');
  }

  setCashValue(field: 'baseValue' | 'rafflePercent' | 'communityPercent', value: number): Promise<CashConfig> {
    return this.call('PATCH', '/cash/config', { field, value });
  }

  // ---- Mercado Pago (reconhecimento do PIX e escolha do plano) ----
  /** As contas já reconhecidas e o cadastro antigo de nome e CPF. */
  async registrationStatus(telegramUserId: number): Promise<{ profile: MercadoPagoProfile | null; accounts: string[] }> {
    const status = await orNull(this.call<{ profile: MercadoPagoProfile | null; accounts?: string[] }>('GET', `/mercado-pago/profile/${telegramUserId}`));
    return { profile: status?.profile ?? null, accounts: status?.accounts ?? [] };
  }

  /** O ID do comprovante diz de quem é um PIX que ninguém reconheceu. */
  claimMercadoPagoPix(user: TelegramUser, pixId: string): Promise<{ amount: number; isSettled: boolean }> {
    return this.call('POST', '/mercado-pago/claim', { user, pixId });
  }

  deleteMercadoPagoProfile(telegramUserId: number): Promise<{ deleted: boolean }> {
    return this.call('DELETE', `/mercado-pago/profile/${telegramUserId}`);
  }

  chooseMercadoPagoPlan(paymentId: string, telegramUserId: number, planId: number, months: number): Promise<MercadoPagoChooseResult> {
    return this.call('POST', `/mercado-pago/payments/${encodeURIComponent(paymentId)}/choose`, { telegramUserId, planId, months });
  }

  upgradeWithMercadoPago(paymentId: string, telegramUserId: number, planId: number, months?: number): Promise<MercadoPagoChooseResult> {
    return this.call('POST', `/mercado-pago/payments/${encodeURIComponent(paymentId)}/upgrade`, { telegramUserId, planId, months });
  }

  requestMercadoPagoSupport(paymentId: string, telegramUserId: number): Promise<MercadoPagoSupportResult> {
    return this.call('POST', `/mercado-pago/payments/${encodeURIComponent(paymentId)}/support`, { telegramUserId });
  }

  // ---- Emojis premium ----
  saveEmojis(pack: CustomEmojiPack): Promise<{ created: number; total: number; withoutImage: string[] }> {
    return this.call('POST', '/custom-emojis', pack);
  }

  saveEmojiImage(id: string, content: Buffer): Promise<void> {
    const form = new FormData();
    form.set('file', new Blob([new Uint8Array(content)]), 'emoji');
    return this.call('PUT', `/custom-emojis/${id}/image`, form);
  }

  // ---- Arquivos ----
  uploadImage(content: Buffer, filename: string): Promise<{ url: string }> {
    const form = new FormData();
    const type = filename.endsWith('.png') ? 'image/png' : filename.endsWith('.webp') ? 'image/webp' : 'image/jpeg';
    form.set('file', new Blob([new Uint8Array(content)], { type }), filename);
    return this.call('POST', '/assets', form);
  }

  private call<T>(method: string, path: string, body?: unknown): Promise<T> {
    return apiRequest<T>(method, `/bot-runtime/${encodeURIComponent(this.botId)}${path}`, body);
  }

  private async change<T>(resource: string, method: string, path: string, body?: unknown): Promise<T> {
    const result = await this.call<T>(method, path, body);
    await forget(this.key(resource));
    return result;
  }

  private key(resource: string): string {
    return `fnbr:runtime:v1:${this.botId}:${resource}`;
  }
}
