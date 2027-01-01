export interface MarketplaceCategory {
  name: string;
  value: string;
  description: string;
  count: number | null;
}

type MarketplaceCategoryDefinition = Omit<MarketplaceCategory, 'count'>;

export const FALLBACK_MARKETPLACE_CATEGORIES: readonly MarketplaceCategoryDefinition[] = [
  {
    name: 'Healthcare',
    value: 'healthcare',
    description: 'Clinical, life sciences, population health, and care operations data.',
  },
  {
    name: 'Finance',
    value: 'finance',
    description: 'Markets, risk, payments, insurance, and business intelligence datasets.',
  },
  {
    name: 'Technology',
    value: 'technology',
    description: 'Software, infrastructure, AI systems, and digital product signals.',
  },
  {
    name: 'Retail',
    value: 'retail',
    description: 'Commerce, merchandising, pricing, inventory, and consumer behavior data.',
  },
  {
    name: 'Real estate',
    value: 'real-estate',
    description: 'Property, location, mobility, construction, and market intelligence.',
  },
  {
    name: 'Marketing',
    value: 'marketing',
    description: 'Audience, advertising, brand, demand generation, and campaign signals.',
  },
  {
    name: 'Government',
    value: 'government',
    description: 'Public sector, civic, regulatory, procurement, and open-data assets.',
  },
  {
    name: 'Other',
    value: 'other',
    description: 'Specialized datasets that do not fit a single marketplace category.',
  },
];

const requestCategoryNames = FALLBACK_MARKETPLACE_CATEGORIES.map(({ name }) => name);
export const REQUEST_CATEGORY_HINT = `Optional, comma-separated. Examples include ${new Intl.ListFormat('en-US').format(requestCategoryNames)}.`;

export function parseRequestCategories(raw: string): string[] {
  const categories = new Set<string>();

  for (const token of raw.split(',')) {
    const trimmed = token.trim();
    if (!trimmed) continue;

    const lower = trimmed.toLowerCase();
    const normalizedName = lower.replace(/\s+/g, ' ');
    const match = FALLBACK_MARKETPLACE_CATEGORIES.find(({ name, value }) =>
      value.toLowerCase() === lower || name.toLowerCase() === normalizedName,
    );
    categories.add(match?.value ?? trimmed);
  }

  return [...categories];
}

// Public listing payloads carry slugs; the category-name endpoint is seller-only.
export const listingCategoryNames: Readonly<Record<string, string>> = {
  'financial-data': 'Financial Data',
  'alternative-data': 'Alternative Data',
  'consumer-retail': 'Consumer & Retail',
  'healthcare-life-sciences': 'Healthcare & Life Sciences',
  'geospatial-location': 'Geospatial & Location',
  'environmental-climate': 'Environmental & Climate',
  'technology-web': 'Technology & Web',
  'government-public': 'Government & Public',
  'energy-utilities': 'Energy & Utilities',
  'transportation-logistics': 'Transportation & Logistics',
  'real-estate-property': 'Real Estate & Property',
  'ai-machine-learning': 'AI & Machine Learning',
};

function normalizeCategory(value: string) {
  return value.trim().toLowerCase().replace(/[\s_]+/g, '-');
}

const categorySlugs = new Map<string, string>([
  [normalizeCategory('Life Sciences / Structural Biology'), 'healthcare-life-sciences'],
  ['science', 'environmental-climate'],
]);
for (const [slug, label] of Object.entries(listingCategoryNames)) {
  categorySlugs.set(slug, slug);
  categorySlugs.set(normalizeCategory(label), slug);
  categorySlugs.set(normalizeCategory(label.replace('&', 'and')), slug);
}

function categorySlug(value: string) {
  return categorySlugs.get(normalizeCategory(value));
}

export function canonicalMarketplaceCategory(value: string) {
  return categorySlug(value) ?? value;
}

export function formatMarketplaceCategoryName(value: string) {
  const slug = categorySlug(value);
  if (slug) return listingCategoryNames[slug];
  const fallbackMatch = FALLBACK_MARKETPLACE_CATEGORIES.find(
    (category) => normalizeCategory(category.value) === normalizeCategory(value),
  );
  if (fallbackMatch) return fallbackMatch.name;

  return value
    .trim()
    .replace(/[-_]+/g, ' ')
    .toLowerCase()
    .replace(/^\w/, (letter) => letter.toUpperCase());
}

function categoryDescription(value: string, name: string) {
  const fallbackMatch = FALLBACK_MARKETPLACE_CATEGORIES.find(
    (category) => normalizeCategory(category.value) === normalizeCategory(value),
  );

  return fallbackMatch?.description ?? `${name} datasets currently available on the marketplace.`;
}

export function getMarketplaceCategories(
  facetCategories: Record<string, number> | null | undefined,
): MarketplaceCategory[] {
  if (!facetCategories || Object.keys(facetCategories).length === 0) {
    return FALLBACK_MARKETPLACE_CATEGORIES.map((category) => ({ ...category, count: null }));
  }

  const categories = new Map<string, MarketplaceCategory>();
  for (const [raw, count] of Object.entries(facetCategories)) {
    if (!Number.isFinite(count) || count <= 0) continue;
    const value = canonicalMarketplaceCategory(raw);
    const name = formatMarketplaceCategoryName(value);
    const previous = categories.get(value);
    categories.set(value, {
      name,
      value,
      description: categoryDescription(value, name),
      count: count + (previous?.count ?? 0),
    });
  }
  return [...categories.values()].sort((a, b) => b.count! - a.count! || a.name.localeCompare(b.name));
}
