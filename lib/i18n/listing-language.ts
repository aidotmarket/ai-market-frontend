import type { AnonymousAllAILocale } from './anonymous-allai';

export const listingLanguageNames = { en: 'English', es: 'Español', 'zh-Hans': '简体中文' } as const;
export type ListingLanguage = keyof typeof listingLanguageNames;

export function parseListingLanguage(value: unknown): ListingLanguage | undefined {
  return value === 'en' || value === 'es' || value === 'zh-Hans' ? value : undefined;
}

export const listingLanguageCopy = {
  en: { label: 'Original listing language', all: 'All languages', unknown: 'Unknown' },
  es: { label: 'Idioma original del anuncio', all: 'Todos los idiomas', unknown: 'Desconocido' },
  'zh-Hans': { label: '商品原始语言', all: '所有语言', unknown: '未知' },
} satisfies Record<AnonymousAllAILocale, { label: string; all: string; unknown: string }>;
