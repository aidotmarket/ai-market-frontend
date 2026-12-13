import type { AnonymousAllAILocale } from './i18n/anonymous-allai';

export const publicListingFloorEnabled = () => process.env.NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED === 'true';
export const PUBLIC_LISTING_FLOOR_CENTS = 25_000;
export const LISTING_MAX_CENTS = 99_999_999;

export function listingPriceCents(value: string, maximumCents = LISTING_MAX_CENTS): number | undefined {
  const match = /^([0-9]{1,12})(?:[.,]([0-9]{1,2}))?$/.exec(value);
  if (!match || match[0] !== value) return undefined;
  const cents = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return cents <= maximumCents ? cents : undefined;
}

export function belowPublicListingFloor(value: string): boolean {
  if (!publicListingFloorEnabled()) return false;
  const cents = listingPriceCents(value);
  return cents !== undefined && cents > 0 && cents < PUBLIC_LISTING_FLOOR_CENTS;
}

export const publicListingPriceCopy = {
  en: {
    draft: 'You can save this price in a private draft. To publish a paid listing, set the price to at least US$250.',
    publish: 'To publish, set the price to at least US$250, save your changes and review the listing again.',
    changes: 'New paid listings require at least US$250. You can save a lower draft price.',
    liveEdit: 'If sales are active, changing the price or pricing option requires a paid price of at least US$250.',
    mixed: 'One-time purchase and subscription',
    assistant: 'New paid publications, resumed sales and live pricing changes require at least US$250. If the priced terms need to change, ask your assistant for a new request.',
    saveChanges: 'Save changes',
    resume: 'If this action resumes sales, the paid price must be at least US$250. If needed, update the price before trying again.',
    savedPrice: 'Set the saved paid price to at least US$250 before publishing or resuming sales.',
    saveFirst: 'Save your pricing changes before publishing.',
    amount: 'Enter a USD amount from $0 to $999,999.99. Use a dot or comma for up to two decimal places and omit thousands separators. Enter 0 for a free listing.',
    amountFormat: 'Enter a USD amount. Use a dot or comma for up to two decimal places and omit thousands separators. Enter 0 for a free listing.',
    refusal: 'Review the USD price and any discounts or minimum quantities. Each public charge and effective amount must be at least US$250. Save any changes and try again.',
  },
  es: {
    draft: 'Puedes guardar este precio en un borrador privado. Para publicar un anuncio de pago, fija un precio de al menos 250 USD.',
    publish: 'Para publicar, fija un precio de al menos 250 USD, guarda los cambios y vuelve a revisar el anuncio.',
    changes: 'Los anuncios de pago nuevos requieren al menos 250 USD. Puedes guardar un precio menor en el borrador.',
    liveEdit: 'Si las ventas están activas, cambiar el precio o la modalidad de pago requiere un precio de al menos 250 USD.',
    mixed: 'Compra única y suscripción',
    assistant: 'Los anuncios de pago nuevos, la reanudación de ventas y los cambios de precio en anuncios activos requieren al menos 250 USD. Si debes cambiar las condiciones de precio, pide a tu asistente una nueva solicitud.',
    saveChanges: 'Guardar cambios',
    resume: 'Si esta acción reanuda las ventas, el precio de pago debe ser de al menos 250 USD. Si es necesario, actualiza el precio antes de volver a intentarlo.',
    savedPrice: 'Guarda un precio de pago de al menos 250 USD antes de publicar o reanudar las ventas.',
    saveFirst: 'Guarda los cambios de precio antes de publicar.',
    amount: 'Introduce un importe de 0 a 999.999,99 USD. Usa un punto o una coma para indicar hasta dos decimales y omite los separadores de miles. Introduce 0 para un anuncio gratuito.',
    amountFormat: 'Introduce un importe en USD. Usa un punto o una coma para indicar hasta dos decimales y omite los separadores de miles. Introduce 0 para un anuncio gratuito.',
    refusal: 'Revisa el precio en USD, los descuentos y las cantidades mínimas. Cada cobro público e importe efectivo debe ser de al menos 250 USD. Guarda los cambios y vuelve a intentarlo.',
  },
  'zh-Hans': {
    draft: '你可以将此价格保存到私有草稿。发布付费商品前，请将价格设为至少 250 美元。',
    publish: '请将价格设为至少 250 美元，保存更改并重新审核商品后再发布。',
    changes: '新发布的付费商品价格必须至少为 250 美元。你可以在草稿中保存较低的价格。',
    liveEdit: '如果商品正在销售，更改价格或定价方式时，付费价格必须至少为 250 美元。',
    mixed: '一次性购买和订阅',
    assistant: '新发布付费商品、恢复销售或更改在售商品的定价时，价格必须至少为 250 美元。若要更改定价条款，请让助理重新发起请求。',
    saveChanges: '保存更改',
    resume: '如果此操作将恢复销售，付费价格必须至少为 250 美元。如有需要，请更新价格后重试。',
    savedPrice: '发布或恢复销售前，请保存至少 250 美元的付费价格。',
    saveFirst: '请先保存价格更改，再发布商品。',
    amount: '请输入 0 至 999,999.99 美元的金额。可用点或逗号分隔最多两位小数，请省略千位分隔符。免费商品请输入 0。',
    amountFormat: '请输入美元金额。可用点或逗号分隔最多两位小数，请省略千位分隔符。免费商品请输入 0。',
    refusal: '请检查美元价格、折扣和最低购买数量。每笔公开收费及其实际金额必须至少为 250 美元。保存更改后重试。',
  },
} satisfies Record<AnonymousAllAILocale, Record<'draft' | 'publish' | 'changes' | 'liveEdit' | 'mixed' | 'assistant' | 'saveChanges' | 'resume' | 'savedPrice' | 'saveFirst' | 'amount' | 'amountFormat' | 'refusal', string>>;

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

export function publicPriceRefusal(error: unknown, copy: typeof publicListingPriceCopy[AnonymousAllAILocale]): string | undefined {
  if (!publicListingFloorEnabled()) return undefined;
  const response = record(record(error)?.response);
  if (response?.status !== 409 && response?.status !== 422 && response?.status !== 400) return undefined;
  const data = record(response.data);
  const detail = data?.detail;
  const structured = record(detail);
  if (response.status === 422 && structured?.code === 'public_price_below_minimum') {
    return structured.currency === 'USD' && structured.minimum_cents === PUBLIC_LISTING_FLOOR_CENTS
      ? copy.refusal : undefined;
  }
  if (response.status === 422 && structured?.code === 'price_below_minimum') {
    const minimum = structured.minimum;
    return structured.currency === 'USD' && typeof minimum === 'string' && !minimum.includes(',') &&
      listingPriceCents(minimum) === PUBLIC_LISTING_FLOOR_CENTS ? copy.refusal : undefined;
  }
  const messages = [detail, structured?.message, record(data?.error)?.message];
  // Read the existing error envelopes. Only classify explicit pricing guidance.
  if (messages.some(message => typeof message === 'string' &&
    /\b(price|pricing|charge|amount)\b/i.test(message) &&
    /\b(floor|minimum|at least|below|under)\b/i.test(message) &&
    /(?:\$|\bUSD)\s*250(?:\.00)?(?!\d|[.,]\d)|\b250(?:\.00)?\s*(USD|dollars)\b|\b25,?000\s*cents\b/i.test(message))) {
    return copy.refusal;
  }
  return undefined;
}
