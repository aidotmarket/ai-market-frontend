import type { ListingShareResponse, PromoteNetwork } from '@/api/share';
const networks: PromoteNetwork[] = ['x', 'li', 'rd', 'bs', 'wa', 'tg', 'em'];
const copy = 'Safe server text';
const title = 'Safe server title';
// X and LinkedIn use the composer hosts the server emits; the quick-share buttons accept only these.
const composers: Partial<Record<PromoteNetwork, string>> = { x: 'https://x.com/intent/post', li: 'https://www.linkedin.com/sharing/share-offsite/' };

export function promoteShare(canShare = true): ListingShareResponse {
  return {
    listing_id: 'listing-1', short_code: 'Code', share_url: 'https://ai.market/l/Code', card_url: 'https://ai.market/l/Code/card.png',
    caption: { og_title: 'Unsafe caption title', og_description: 'Draft description', caption_text: 'Draft text', status: 'machine' },
    promote: {
      enabled: true, can_share: canShare, ttl_seconds: 45,
      links: canShare ? Object.fromEntries(networks.map(net => {
        const share_url = `https://ai.market/l/Code/${net}`;
        const query = net === 'em'
          ? new URLSearchParams({ subject: title, body: `${copy}\n${share_url}` })
          : new URLSearchParams({ url: share_url, text: copy });
        return [net, {
          share_url,
          compose_url: `${net === 'em' ? 'mailto:' : composers[net] ?? `https://compose.example/${net}`}?${query}`,
          prefilled: net !== 'li' && net !== 'rd',
        }];
      })) : {},
      copy_text: copy, share_title: title, rules: 'Attribution rules',
      counts: [{ network: 'x', opens: { all: 10, d30: 3 }, inquiries: { all: { value: null, masked: true }, d30: { value: 0, masked: false } } }],
    },
  };
}
