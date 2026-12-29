/** Aceita "1.234,56", "1234.56" e "R$ 38". Devolve `null` se não for um valor. */
export function parseMoney(input: string): number | null {
  const text = input.replace(/R\$|\s/gi, '');
  if (!/^\d[\d.,]*$/.test(text)) return null;
  const normalized = text.includes(',') ? text.replace(/\./g, '').replace(',', '.')
    : /^\d+\.\d{1,2}$/.test(text) ? text : text.replace(/\./g, '');
  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
}

/** "DD/MM/AAAA" vira "AAAA-MM-DD"; datas que não existem são recusadas. */
export function parseDate(input: string): string | null {
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(input.trim());
  if (!match) return null;
  const iso = `${match[3]}-${match[2].padStart(2, '0')}-${match[1].padStart(2, '0')}`;
  const date = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(iso) ? iso : null;
}

/** Data com hora opcional, no horário de São Paulo: "24/12/2026 às 20h", "24/12/2026, 20:30:00". */
export function parseDateTime(input: string): string | undefined {
  const match = /(\d{1,2}\/\d{1,2}\/\d{4})(?:\D+(\d{1,2})(?:[:h](\d{2}))?)?/.exec(input);
  const date = match && parseDate(match[1]);
  if (!date) return undefined;
  const [hour, minute] = [Number(match[2] ?? 0), Number(match[3] ?? 0)];
  if (hour > 23 || minute > 59) return undefined;
  return `${date}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00-03:00`;
}

export interface CaptionInfo { title?: string; date?: string; type?: string; cost?: number }

/** Campos que os administradores escrevem na legenda da foto. "Sorteio" segue aceito, para as legendas antigas. */
export function parseCaption(caption: string): CaptionInfo {
  const field = (pattern: RegExp) => pattern.exec(caption)?.[1].trim() || undefined;
  const date = field(/Data (?:do Sorteio|da Ação(?: Promocional)?):\s*(.+?)(?:\n|$)/i);
  const value = field(/Valor:\s*R?\$?\s*([\d,.]+)/i);
  return {
    title: field(/Título:\s*(.+?)(?:\n|$)/i),
    date: date && parseDateTime(date),
    type: field(/Tipo de (?:Sorteio|Ação(?: Promocional)?):\s*(.+?)(?:\n|$)/i)?.slice(0, 50),
    cost: value ? parseMoney(value.replace(/[.,]+$/, '')) ?? undefined : undefined,
  };
}

export interface PaymentArgs { months?: number; amount?: number; startDate?: string; endDate?: string }

/** Argumentos do /sub: vazio, `meses#valor` ou `DD/MM/AAAA#DD/MM/AAAA#valor`. `null` se o formato não for reconhecido. */
export function parsePayment(args: string): PaymentArgs | null {
  if (!args) return { months: 1 };
  const parts = args.split('#').map((part) => part.trim());
  const amount = parseMoney(parts.at(-1)!);
  if (!amount) return null;
  if (parts.length === 3) {
    const [startDate, endDate] = [parseDate(parts[0]), parseDate(parts[1])];
    return startDate && endDate && startDate < endDate ? { startDate, endDate, amount } : null;
  }
  const months = Number(parts[0]);
  return parts.length === 2 && Number.isInteger(months) && months > 0 ? { months, amount } : null;
}
