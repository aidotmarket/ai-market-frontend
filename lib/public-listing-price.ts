import type { AnonymousAllAILocale } from './i18n/anonymous-allai';

export const publicListingFloorEnabled = () => process.env.NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED === 'true';
export const PUBLIC_LISTING_FLOOR_CENTS = 25_000;

export function listingPriceCents(value: string): number | undefined {
  const match = /^([0-9]{1,12})(?:[.,]([0-9]{1,2}))?$/.exec(value);
  if (!match || match[0] !== value) return undefined;
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}

export function belowPublicListingFloor(value: string): boolean {
  if (!publicListingFloorEnabled()) return false;
  const cents = listingPriceCents(value);
  return cents !== undefined && cents < PUBLIC_LISTING_FLOOR_CENTS;
}

export const publicListingPriceCopy = {
  en: {
    draft: 'You can save this price in a private draft. To publish a public commercial listing, set the price to at least US$250.',
    publish: 'To publish, set the price to at least US$250, save your changes and review the listing again.',
    changes: 'Publishing a public commercial listing requires at least US$250. You can save a lower draft price.',
    liveEdit: 'Changing the price or pricing option of a live public commercial listing requires at least US$250.',
    mixed: 'One-time purchase and subscription',
    assistant: 'Publishing, resuming sales or changing live pricing on a public commercial listing requires at least US$250.',
    assistantRetry: 'Ask your assistant for a new request after correcting the pricing details.',
    saveChanges: 'Save changes',
    resume: 'If this action resumes public commercial sales, the price must be at least US$250. If needed, update the price before trying again.',
    savedPrice: 'Public commercial listings require a saved price of at least US$250 to publish or resume sales.',
    saveFirst: 'Save your pricing changes before publishing.',
    amountFormat: 'Enter a USD amount. Use a dot or comma for up to two decimal places and omit thousands separators.',
    integerCents: 'Enter the USD price as whole cents, then review again.',
    legacyAmountFormat: 'Enter a USD amount. Use a dot or comma for up to two decimal places and omit thousands separators. Enter 0 for a free listing.',
    gatewayDraftPrice: 'Enter 0 or at least US$25 for this private draft.',
    workspaceDraftPrice: 'Enter 0 or US$25 to US$999,999.99 for this private draft. Use a dot or comma for up to two decimal places and omit thousands separators.',
    belowMinimum: 'Set the public commercial price to at least US$250, save your changes and review again.',
    unsupportedCurrency: 'Use USD for the listing price. Save the USD amount and review again.',
    confirmationRequired: 'Enter and confirm one explicit USD price with up to two decimal places, then review again.',
    effectivePriceUnproven: 'Use a fixed price for one purchase. Remove discounts or quantity terms that checkout cannot enforce, then review again.',
    refusal: 'Review the USD price and any discounts or minimum quantities. Each public charge and effective amount must be at least US$250. Save any changes and try again.',
  },
  es: {
    draft: 'Puedes guardar este precio en un borrador privado. Para publicar un anuncio comercial público, fija un precio de al menos 250 USD.',
    publish: 'Para publicar, fija un precio de al menos 250 USD, guarda los cambios y vuelve a revisar el anuncio.',
    changes: 'Publicar un anuncio comercial público requiere al menos 250 USD. Puedes guardar un precio menor en el borrador.',
    liveEdit: 'Cambiar el precio o la modalidad de pago de un anuncio comercial público activo requiere al menos 250 USD.',
    mixed: 'Compra única y suscripción',
    assistant: 'Publicar un anuncio comercial público, reanudar sus ventas o cambiar su precio mientras está activo requiere al menos 250 USD.',
    assistantRetry: 'Después de corregir las condiciones de precio, pide a tu asistente una nueva solicitud.',
    saveChanges: 'Guardar cambios',
    resume: 'Si esta acción reanuda las ventas de un anuncio comercial público, el precio debe ser de al menos 250 USD. Si es necesario, actualiza el precio antes de volver a intentarlo.',
    savedPrice: 'Para publicar un anuncio comercial público o reanudar sus ventas, el precio guardado debe ser de al menos 250 USD.',
    saveFirst: 'Guarda los cambios de precio antes de publicar.',
    amountFormat: 'Introduce un importe en USD. Usa un punto o una coma para indicar hasta dos decimales y omite los separadores de miles.',
    integerCents: 'Introduce el precio en centavos de dólar enteros y vuelve a revisarlo.',
    legacyAmountFormat: 'Introduce un importe en USD. Usa un punto o una coma para indicar hasta dos decimales y omite los separadores de miles. Introduce 0 para un anuncio gratuito.',
    gatewayDraftPrice: 'Introduce 0 o al menos 25 USD para este borrador privado.',
    workspaceDraftPrice: 'Introduce 0 o un importe entre 25 y 999 999,99 USD para este borrador privado. Usa un punto o una coma para indicar hasta dos decimales y omite los separadores de miles.',
    belowMinimum: 'Fija el precio del anuncio comercial público en al menos 250 USD, guarda los cambios y vuelve a revisarlo.',
    unsupportedCurrency: 'Usa USD para el precio del anuncio. Guarda el importe en USD y vuelve a revisarlo.',
    confirmationRequired: 'Introduce y confirma un único precio explícito en USD con hasta dos decimales y vuelve a revisarlo.',
    effectivePriceUnproven: 'Usa un precio fijo para una sola compra. Elimina los descuentos o las condiciones de cantidad que el proceso de compra no puede aplicar y vuelve a revisar el anuncio.',
    refusal: 'Revisa el precio en USD, los descuentos y las cantidades mínimas. Cada cobro público e importe efectivo debe ser de al menos 250 USD. Guarda los cambios y vuelve a intentarlo.',
  },
  'zh-Hans': {
    draft: '你可以将此价格保存到私有草稿。发布公开销售的商品前，请将价格设为至少 250 美元。',
    publish: '请将价格设为至少 250 美元，保存更改并重新审核商品后再发布。',
    changes: '公开销售的商品发布时，价格必须至少为 250 美元。你可以在草稿中保存较低的价格。',
    liveEdit: '更改公开在售商品的价格或定价方式时，价格必须至少为 250 美元。',
    mixed: '一次性购买和订阅',
    assistant: '公开发布销售商品、恢复销售或更改在售商品的定价时，价格必须至少为 250 美元。',
    assistantRetry: '更正定价信息后，请让助理重新发起请求。',
    saveChanges: '保存更改',
    resume: '如果此操作将恢复公开销售，价格必须至少为 250 美元。如有需要，请更新价格后重试。',
    savedPrice: '商品公开发布销售或恢复销售时，已保存的价格必须至少为 250 美元。',
    saveFirst: '请先保存价格更改，再发布商品。',
    amountFormat: '请输入美元金额。可用点或逗号分隔最多两位小数，请省略千位分隔符。',
    integerCents: '请以整数美分输入价格，然后重新审核。',
    legacyAmountFormat: '请输入美元金额。可用点或逗号分隔最多两位小数，请省略千位分隔符。免费商品请输入 0。',
    gatewayDraftPrice: '此私有草稿的价格可填 0 或至少 25 美元。',
    workspaceDraftPrice: '此私有草稿的价格可填 0 或 25 至 999,999.99 美元。可用点或逗号分隔最多两位小数，请省略千位分隔符。',
    belowMinimum: '请将公开销售的商品价格设为至少 250 美元，保存更改并重新审核。',
    unsupportedCurrency: '请使用美元为商品定价。保存美元金额后重新审核。',
    confirmationRequired: '请输入并确认一个明确的美元价格，最多两位小数，然后重新审核。',
    effectivePriceUnproven: '请为单次购买设置固定价格。移除结账时无法执行的折扣或数量条款，然后重新审核。',
    refusal: '请检查美元价格、折扣和最低购买数量。每笔公开收费及其实际金额必须至少为 250 美元。保存更改后重试。',
  },
} satisfies Record<AnonymousAllAILocale, Record<'draft' | 'publish' | 'changes' | 'liveEdit' | 'mixed' | 'assistant' | 'assistantRetry' | 'saveChanges' | 'resume' | 'savedPrice' | 'saveFirst' | 'amountFormat' | 'integerCents' | 'legacyAmountFormat' | 'gatewayDraftPrice' | 'workspaceDraftPrice' | 'belowMinimum' | 'unsupportedCurrency' | 'confirmationRequired' | 'effectivePriceUnproven' | 'refusal', string>>;

type PriceCopy = typeof publicListingPriceCopy[AnonymousAllAILocale];

export function publicPriceReason(code: unknown, copy: PriceCopy): string | undefined {
  if (!publicListingFloorEnabled()) return undefined;
  switch (code) {
    case 'public_price_below_minimum': return copy.belowMinimum;
    case 'public_price_invalid': return copy.amountFormat;
    case 'public_price_currency_unsupported': return copy.unsupportedCurrency;
    case 'public_price_confirmation_required': return copy.confirmationRequired;
    case 'public_effective_price_unproven': return copy.effectivePriceUnproven;
    default: return undefined;
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

export function publicPriceRefusal(error: unknown, copy: PriceCopy): string | undefined {
  if (!publicListingFloorEnabled()) return undefined;
  const response = record(record(error)?.response);
  if (response?.status !== 409 && response?.status !== 422 && response?.status !== 400) return undefined;
  const data = record(response.data);
  const detail = data?.detail;
  const structured = record(detail);
  if (response.status === 422) {
    if (structured?.currency !== 'USD') return undefined;
    if (structured.code === 'price_below_minimum') {
      const minimum = structured.minimum;
      return typeof minimum === 'string' && !minimum.includes(',') &&
        listingPriceCents(minimum) === PUBLIC_LISTING_FLOOR_CENTS ? copy.refusal : undefined;
    }
    if (structured.minimum_cents !== PUBLIC_LISTING_FLOOR_CENTS) return undefined;
    const field = structured.code === 'public_price_currency_unsupported' ? 'currency' : 'price';
    if (structured.code === 'public_price_invalid' && structured.field === 'price_cents') return copy.integerCents;
    return structured.field === field ? publicPriceReason(structured.code, copy) : undefined;
  }
  if (typeof structured?.code === 'string' && structured.code.startsWith('public_')) return undefined;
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
