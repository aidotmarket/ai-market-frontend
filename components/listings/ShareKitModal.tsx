'use client';

import { useId, useState } from 'react';
import type { PromoteNetwork, PromoteOut } from '@/api/share';
import { secondaryButtonClass } from '@/components/ui/button-styles';

export const PROMOTE_NETWORKS = {
  x: 'X', li: 'LinkedIn', rd: 'Reddit', bs: 'Bluesky', wa: 'WhatsApp', tg: 'Telegram', em: 'Email',
} satisfies Record<PromoteNetwork, string>;

export function PromoteNetworkLinks({ promote }: { promote: PromoteOut }) {
  const [message, setMessage] = useState<{ network: PromoteNetwork; copied: boolean } | null>(null);

  async function copyPostText(network: PromoteNetwork) {
    try {
      await navigator.clipboard.writeText(promote.copy_text);
      setMessage({ network, copied: true });
    } catch {
      setMessage({ network, copied: false });
    }
  }

  return (
    <>
      <div className="flex flex-wrap gap-2">
        {(Object.keys(PROMOTE_NETWORKS) as PromoteNetwork[]).map((network) => {
          const link = promote.links[network];
          if (!link) return null;

          return (
            <a key={network} href={link.compose_url || link.share_url} target="_blank" rel="noopener noreferrer"
              className={secondaryButtonClass} onClick={() => {
                setMessage(null);
                if (!link.prefilled && promote.copy_text) void copyPostText(network);
              }}>
              {PROMOTE_NETWORKS[network]}
            </a>
          );
        })}
      </div>
      {message && (
        <div role="status" className="text-xs text-gray-700">
          {message.copied ? `Caption copied. Paste it into your ${PROMOTE_NETWORKS[message.network]} post.` : (
            <>
              <p>Copy this caption to paste into {PROMOTE_NETWORKS[message.network]}.</p>
              <p className="mt-1 whitespace-pre-line [overflow-wrap:anywhere]">{promote.copy_text}</p>
            </>
          )}
        </div>
      )}
    </>
  );
}

export default function ShareKitModal({ cardUrl, promote, onClose }: {
  cardUrl: string;
  promote: PromoteOut;
  onClose: () => void;
}) {
  const titleId = useId();
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <div className="max-h-[90vh] w-full max-w-3xl space-y-4 overflow-y-auto rounded-lg bg-white p-5 shadow-xl">
        <div className="flex items-center justify-between">
          <h2 id={titleId} className="text-lg font-semibold text-gray-900">Share kit</h2>
          <button type="button" onClick={onClose} className="rounded-md border border-gray-300 px-3 py-2 text-sm hover:bg-gray-50">Close</button>
        </div>
        <img src={cardUrl} alt="Share card preview" className="aspect-[1.91/1] w-full rounded-md border border-gray-200 object-cover" />
        <p className="font-medium text-gray-900">{promote.share_title}</p>
        <p className="whitespace-pre-line [overflow-wrap:anywhere] text-sm text-gray-700">{promote.copy_text}</p>
        <PromoteNetworkLinks promote={promote} />
      </div>
    </div>
  );
}
