import { isAxiosError } from 'axios';
import { isServer, type QueryClient, type QueryKey } from '@tanstack/react-query';
import { retryAfterDelaySeconds } from './retryAfter';

const FALLBACK_SECONDS = 60;

export class MarketplaceRateLimitError extends Error {
  constructor(private readonly retryAt: number) {
    super('Too many searches. Try again in a moment.');
    this.name = 'MarketplaceRateLimitError';
  }

  remainingMs() {
    return Math.max(0, this.retryAt - performance.now());
  }
}

// Keep cooldowns across query remounts, cache resets, and restoration refetches.
const cooldowns = new Map<string, MarketplaceRateLimitError>();

export async function withMarketplaceCooldown<T>(key: string, request: () => Promise<T>): Promise<T> {
  for (const [requestKey, cooldown] of cooldowns) {
    if (cooldown.remainingMs() === 0) cooldowns.delete(requestKey);
  }
  const cooldown = cooldowns.get(key);
  if (cooldown) throw cooldown;

  try {
    return await request();
  } catch (error) {
    if (!isAxiosError(error) || error.response?.status !== 429) throw error;

    const delay = retryAfterDelaySeconds(error.response.headers);
    const remaining = Math.max(0, delay ?? FALLBACK_SECONDS) * 1000;
    const activeCooldown = cooldowns.get(key);
    if (activeCooldown && activeCooldown.remainingMs() >= remaining) throw activeCooldown;

    const rateLimit = new MarketplaceRateLimitError(performance.now() + remaining);
    if (remaining > 0) cooldowns.set(key, rateLimit);
    throw rateLimit;
  }
}

export function marketplaceRetry(client: QueryClient, queryKey: QueryKey) {
  return (failureCount: number, error: Error) => {
    if (error instanceof MarketplaceRateLimitError) return false;
    const retry = client.defaultQueryOptions({ queryKey }).retry ?? (isServer ? 0 : 3);
    if (typeof retry === 'function') return retry(failureCount, error);
    return typeof retry === 'number' ? failureCount < retry : retry;
  };
}
