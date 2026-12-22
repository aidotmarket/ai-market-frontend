import type { AnonymousChatEvent } from '@/api/anonymousChat';

export interface FallbackDestinations {
  search?: string;
  request?: '/requests/new';
}

function marketplaceUrl(raw: string) {
  if (!/^\/(?!\/)|^https:\/\//i.test(raw) || /[\\\s]/.test(raw)) return;
  let url: URL;
  try {
    url = new URL(raw, 'https://ai.market');
  } catch {
    return;
  }
  if (url.origin !== 'https://ai.market' || url.username || url.password) return;
  return url;
}

export function anonymousFallbackDestinations(
  event: AnonymousChatEvent
): FallbackDestinations | undefined {
  if (event.type !== 'safe_failure') return;
  if (event.outcome !== 'answer_unverified') return;
  const copy = typeof event.text === 'string' && event.text.trim() ? event.text : event.message;
  if (typeof copy !== 'string') return;

  const destinations: FallbackDestinations = {};
  for (const [, href] of copy.matchAll(/\[[^\]\n]+\]\(([^)\n]+)\)/g)) {
    const url = marketplaceUrl(href);
    if (!url) continue;

    if (url.pathname === '/requests/new') destinations.request = '/requests/new';
    if (!destinations.search && (url.pathname === '/listings' || url.pathname === '/search')) {
      const query = url.searchParams.get('q')?.trim();
      destinations.search = query ? `/search?q=${encodeURIComponent(query)}` : '/search';
    }
  }
  if (destinations.search || destinations.request) return destinations;
}
