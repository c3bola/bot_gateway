import { Telegram } from 'telegraf';
import { callTelegram, isPermanent, sleep, withRetry } from '../../core/telegram/message';
import { commentPlace } from './discussion';

interface Target { key: string; chatId: number; threadId?: number }
/** `message`: nova mensagem com os arquivos. `comment`: comentário na postagem, no grupo de discussão do canal. */
export type FileMode = 'off' | 'message' | 'comment';
/** `fallback`: não havia onde comentar, e os arquivos foram para o próprio canal. */
export type FileStatus = 'message' | 'comment' | 'fallback' | 'failed';
export interface ShopPost {
  kind: 'shop' | 'prediction' | 'result'; shopDate: string; revision: number;
  /** HTML que já cabe no limite do Telegram, conferido pela API. */
  caption: string;
  imagesBase64: string[]; fileMode: FileMode; fileName: string; targets: Target[];
}
/** `permanent`: o Telegram recusou de vez (bot removido, tópico apagado); repetir não adianta. */
export interface PostResult { key: string; ok: boolean; messageId?: number; fileStatus?: FileStatus; permanent?: boolean; error?: string }

interface Sent { message_id: number; photo?: { file_id: string }[]; document?: { file_id: string } }
type Media = 'photo' | 'document';
/** Um álbum do Telegram vai até dez itens. */
const MAX_ALBUM = 10;
const reason = (error: unknown) => error instanceof Error ? error.message : String(error);

/** Envia as mesmas imagens a vários destinos: o primeiro recebe os arquivos, e os outros, o código que o Telegram deu a eles. */
class Album {
  private fileIds: string[] | null = null;
  private readonly files: { source: Buffer; filename: string }[];

  constructor(private readonly type: Media, { imagesBase64, fileName }: ShopPost) {
    this.files = imagesBase64.slice(0, MAX_ALBUM).map((data, index, { length }) => ({ source: Buffer.from(data, 'base64'), filename: `${fileName}${length > 1 ? `-${index + 1}` : ''}.jpg` }));
  }

  /** Devolve a primeira mensagem, a que leva a legenda. */
  async send(telegram: Telegram, { chatId, threadId, replyTo, caption }: { chatId: number; threadId?: number; replyTo?: number; caption?: string }): Promise<number> {
    const media = this.fileIds ?? this.files;
    const text = caption ? { caption, parse_mode: 'HTML' } : {};
    const common = {
      chat_id: chatId, message_thread_id: threadId,
      // Em texto: num envio com arquivos, o Telegraf descarta um objeto sem avisar.
      ...(replyTo ? { reply_parameters: JSON.stringify({ message_id: replyTo, allow_sending_without_reply: true }) } : {}),
    };
    const sent = await withRetry(() => media.length === 1
      ? callTelegram<Sent>(telegram, this.type === 'photo' ? 'sendPhoto' : 'sendDocument', { ...common, [this.type]: media[0], ...text }).then((message) => [message])
      : callTelegram<Sent[]>(telegram, 'sendMediaGroup', { ...common, media: media.map((file, index) => ({ type: this.type, media: file, ...(index ? {} : text) })) }));
    const ids = sent.map(({ photo, document }) => this.type === 'photo' ? photo?.at(-1)?.file_id : document?.file_id);
    if (ids.length === media.length && ids.every((id) => id !== undefined)) this.fileIds = ids;
    return sent[0].message_id;
  }
}

/**
 * Publica as imagens em cada destino e, quando pedido, também os arquivos sem a compressão do Telegram. `onPosted` roda antes dos
 * arquivos: uma queda dali em diante não repete a publicação.
 */
export async function deliverShopPost(telegram: Telegram, post: ShopPost, onPosted?: (results: PostResult[]) => Promise<unknown>, waitMs?: number): Promise<PostResult[]> {
  const photos = new Album('photo', post);
  const results: PostResult[] = [];
  for (const { key, chatId, threadId } of post.targets) {
    try {
      results.push({ key, ok: true, messageId: await photos.send(telegram, { chatId, threadId, caption: post.caption }) });
    } catch (error) {
      console.warn(`[Loja Fortnite] Falha ao postar em ${key}:`, reason(error));
      results.push({ key, ok: false, permanent: isPermanent(error), error: reason(error) });
    }
    await sleep(250);
  }
  await onPosted?.(results);
  if (post.fileMode === 'off') return results;

  const documents = new Album('document', post);
  for (const [index, { key, chatId, threadId }] of post.targets.entries()) {
    const result = results[index];
    if (!result.ok || !result.messageId) continue;
    try {
      const place = post.fileMode === 'comment' ? await commentPlace(telegram, chatId, result.messageId, waitMs) : 'group';
      if (place && place !== 'group') await documents.send(telegram, { chatId: place.chatId, replyTo: place.messageId });
      else await documents.send(telegram, { chatId, threadId, replyTo: result.messageId });
      result.fileStatus = place === 'group' ? 'message' : place ? 'comment' : 'fallback';
    } catch (error) {
      console.warn(`[Loja Fortnite] Arquivo não enviado em ${key}:`, reason(error));
      result.fileStatus = 'failed';
    }
    await sleep(250);
  }
  return results;
}
