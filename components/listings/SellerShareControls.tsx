'use client';

import { useEffect, useId, useRef, useState } from 'react';
import {
  fetchListingShare,
  updateListingShareCaption,
  type ListingShareCaption,
  type ListingShareResponse,
  type PromoteOut,
} from '@/api/share';
import ShareKitModal, { PROMOTE_NETWORKS, PromoteNetworkLinks } from './ShareKitModal';
import { primaryButtonClass } from '@/components/ui/button-styles';

interface SellerShareControlsProps {
  listingId: string;
  locale?: string;
  compact?: boolean;
  shareRequests?: ListingShareRequests;
}

interface ListingShareRequest {
  request: Promise<ListingShareResponse>;
  response?: ListingShareResponse;
  expiresAt?: number;
}

// A seller page can keep the same request when a row is refreshed or paged away.
export type ListingShareRequests = Map<string, ListingShareRequest>;

function isStale(entry: ListingShareRequest) {
  return entry.expiresAt !== undefined && Date.now() >= entry.expiresAt;
}

function requestListingShare(
  requests: ListingShareRequests, key: string, listingId: string, locale?: string,
) {
  const cached = requests.get(key);
  if (cached && !isStale(cached)) return cached.request;

  const entry: ListingShareRequest = {
    request: fetchListingShare(listingId, locale).then((response) => {
      entry.response = response;
      if (response.promote) entry.expiresAt = Date.now() + response.promote.ttl_seconds * 1000;
      return response;
    }, (error) => {
      if (requests.get(key) === entry) requests.delete(key);
      throw error;
    }),
  };
  requests.set(key, entry);
  return entry.request;
}

interface CaptionForm {
  og_title: string;
  og_description: string;
  caption_text: string;
}

function toCaptionForm(caption: ListingShareCaption | null): CaptionForm {
  return {
    og_title: caption?.og_title || '',
    og_description: caption?.og_description || '',
    caption_text: caption?.caption_text || '',
  };
}

function selectDraftCaption(
  captions: ListingShareCaption[],
  locale?: string,
): ListingShareCaption | null {
  if (captions.length === 0) return null;
  return captions.find((caption) => caption.locale === locale) || captions[0];
}

export default function SellerShareControls(props: SellerShareControlsProps) {
  const requestKey = JSON.stringify([props.listingId, props.locale]);
  return <ListingShareControls key={requestKey} {...props} requestKey={requestKey} />;
}

function ListingShareControls({
  listingId,
  locale,
  compact = false,
  shareRequests,
  requestKey,
}: SellerShareControlsProps & { requestKey: string }) {
  const [localRequests] = useState<ListingShareRequests>(() => new Map());
  const requests = shareRequests ?? localRequests;
  const [open, setOpen] = useState(false);
  const [share, setShare] = useState(() => requests.get(requestKey)?.response ?? null);
  const [form, setForm] = useState(() => toCaptionForm(share?.caption ?? null));
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [loadFailed, setLoadFailed] = useState(false);
  const [copied, setCopied] = useState(false);
  const [fallbackUsed, setFallbackUsed] = useState<boolean | null>(null);
  const [kitOpen, setKitOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const unavailableMessage = useRef<HTMLParagraphElement>(null);
  const focusUnavailable = useRef(false);
  const panelId = useId();
  const promote = share?.promote;
  const unavailable = share !== null && !isSharingAvailable(promote);

  async function loadShare(syncForm = false) {
    setLoading(true);
    setLoadFailed(false);
    setError('');
    try {
      const request = requestListingShare(requests, requestKey, listingId, locale);
      const response = await request;
      if (requests.get(requestKey)?.request !== request) return null;
      focusUnavailable.current = document.activeElement === toggle.current;
      setShare(response);
      if (syncForm) setForm(toCaptionForm(response.caption));
      return response;
    } catch {
      setShare(null);
      setKitOpen(false);
      setLoadFailed(true);
      return null;
    } finally {
      setLoading(false);
    }
  }

  function getFreshPromote() {
    if (saving || loading) return null;
    const entry = requests.get(requestKey);
    if (entry && entry.response === share && !isStale(entry)) {
      return isSharingAvailable(promote) ? promote : null;
    }
    return loadShare().then((response) =>
      isSharingAvailable(response?.promote) ? response.promote : null,
    );
  }

  useEffect(() => {
    if (unavailable && focusUnavailable.current && document.activeElement === document.body) {
      unavailableMessage.current?.focus();
    }
  }, [unavailable]);

  const effectiveLocale = locale ?? share?.locale;
  const captionStatus = share?.caption?.status;
  const isFlagged = captionStatus === 'flagged';
  const statusMessage = fallbackUsed ? 'Fallback caption used. Review before posting.'
    : isFlagged ? 'Caption flagged for review. Public metadata will use the safe fallback.'
      : captionStatus ? `Caption status: ${captionStatus}` : '';

  async function copyLink() {
    if (!share?.share_url) return;
    try {
      await navigator.clipboard.writeText(share.share_url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setError('Could not copy the share link.');
    }
  }

  async function nativeShare() {
    if (!share) return;
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({
          url: share.share_url,
          title: promote?.share_title,
          text: promote?.copy_text,
        });
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
      }
    }
    await copyLink();
  }

  async function regenerateCaption() {
    setSaving(true);
    setError('');
    try {
      const result = await updateListingShareCaption(listingId, {
        mode: 'regenerate',
        locale: effectiveLocale,
      });
      if ('captions' in result) {
        const caption = selectDraftCaption(result.captions, effectiveLocale);
        setFallbackUsed(!!result.fallback_used);
        if (caption) {
          setShare((prev) => prev ? { ...prev, caption } : prev);
          setForm(toCaptionForm(caption));
          requests.delete(requestKey);
          await loadShare();
        }
      }
    } catch {
      setError('Could not regenerate the caption.');
    } finally {
      setSaving(false);
    }
  }

  async function saveCaption() {
    setSaving(true);
    setError('');
    try {
      const result = await updateListingShareCaption(listingId, {
        mode: 'accept_edit',
        locale: effectiveLocale,
        ...form,
      });
      if ('caption' in result) {
        setShare((prev) => prev ? { ...prev, caption: result.caption } : prev);
        setForm(toCaptionForm(result.caption));
        setFallbackUsed(null);
        requests.delete(requestKey);
        await loadShare();
      }
    } catch {
      setError('Could not save the caption.');
    } finally {
      setSaving(false);
    }
  }

  if (unavailable) {
    return (
      <p ref={unavailableMessage} tabIndex={-1} role="status" className="text-sm text-gray-600">
        Sharing isn&apos;t available yet.
      </p>
    );
  }

  return (
    <div className={compact ? (open ? 'min-w-0 basis-full text-left' : 'min-w-0 text-left') : 'rounded-lg border border-gray-200 bg-white p-4'}>
      <button
        type="button"
        ref={toggle}
        onClick={() => {
          if (!open && !saving && !loading) {
            const entry = requests.get(requestKey);
            if (!entry || entry.response !== share || isStale(entry)) void loadShare(!share);
          }
          setOpen((value) => !value);
        }}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        className={compact ? `min-h-11 w-auto! ${primaryButtonClass}` : 'rounded-md border border-[#3F51B5] px-3 py-1.5 text-xs font-medium text-[#3F51B5] hover:bg-[#E8EAF6]'}
      >
        {open ? 'Hide share' : 'Share'}
      </button>

      {open && (
        <div id={panelId} className="mt-3 space-y-4">
          {loading && (
            <p className="text-sm text-gray-500" role="status">
              Loading share controls...
            </p>
          )}

          {error && (
            <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700" role="alert">
              {error}
            </div>
          )}

          {loadFailed && (
            <div className="space-y-2 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">
              <p role="alert">We could not load your sharing options just now.</p>
              <button type="button" className="underline" onClick={() => void loadShare(true)}>Try again</button>
            </div>
          )}

          {share && isSharingAvailable(promote) && (
            <>
              <div className="grid min-w-0 gap-4 md:grid-cols-[minmax(0,240px)_minmax(0,1fr)]">
                <div>
                  <img
                    src={share.card_url}
                    alt="Share card preview"
                    className="aspect-[1.91/1] w-full rounded-md border border-gray-200 object-cover"
                  />
                  <p className="mt-2 break-all text-xs text-gray-500">{share.share_url}</p>
                  <p className="mt-1 text-xs text-gray-500">Code: {share.short_code}</p>
                </div>

                <div className="space-y-3">
                  <h3 className="text-sm font-semibold text-gray-900">Promote your listing</h3>
                  <PromoteNetworkLinks promote={promote} getFreshPromote={getFreshPromote} />
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={copyLink}
                      disabled={saving || loading}
                      className="rounded-md bg-[#3F51B5] px-3 py-2 text-xs font-medium text-white hover:bg-[#303F9F]"
                    >
                      {copied ? 'Copied' : 'Copy link'}
                    </button>
                    <button
                      type="button"
                      onClick={nativeShare}
                      disabled={saving || loading}
                      className="rounded-md border border-gray-300 px-3 py-2 text-xs font-medium text-gray-700 hover:bg-gray-50"
                    >
                      Native share
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        if (await getFreshPromote()) setKitOpen(true);
                      }}
                      disabled={saving || loading}
                      className="rounded-md border border-gray-300 px-3 py-2 text-xs font-medium text-gray-700 hover:bg-gray-50"
                    >
                      Share kit
                    </button>
                  </div>

                  {statusMessage && (
                    <p className={`text-xs ${isFlagged || fallbackUsed ? 'text-amber-700' : 'text-gray-500'}`}>
                      {statusMessage}
                    </p>
                  )}

                  <div className="space-y-2">
                    <label className="block text-xs font-medium text-gray-700">
                      OG title
                      <input
                        type="text"
                        value={form.og_title}
                        onChange={(event) => setForm((prev) => ({ ...prev, og_title: event.target.value }))}
                        className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#3F51B5]"
                      />
                    </label>
                    <label className="block text-xs font-medium text-gray-700">
                      OG description
                      <textarea
                        rows={2}
                        value={form.og_description}
                        onChange={(event) => setForm((prev) => ({ ...prev, og_description: event.target.value }))}
                        className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#3F51B5]"
                      />
                    </label>
                    <label className="block text-xs font-medium text-gray-700">
                      Caption
                      <textarea
                        rows={3}
                        value={form.caption_text}
                        onChange={(event) => setForm((prev) => ({ ...prev, caption_text: event.target.value }))}
                        className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#3F51B5]"
                      />
                    </label>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={regenerateCaption}
                      disabled={saving || loading}
                      className="rounded-md border border-gray-300 px-3 py-2 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                    >
                      Regenerate
                    </button>
                    <button
                      type="button"
                      onClick={saveCaption}
                      disabled={saving || loading}
                      className="rounded-md bg-gray-900 px-3 py-2 text-xs font-medium text-white hover:bg-gray-800 disabled:opacity-50"
                    >
                      Save edit
                    </button>
                  </div>
                </div>
              </div>

              <PromoteCounts promote={promote} />
              {kitOpen && <ShareKitModal cardUrl={share.card_url} promote={promote} getFreshPromote={getFreshPromote} onClose={() => setKitOpen(false)} />}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function isSharingAvailable(promote: PromoteOut | null | undefined): promote is PromoteOut {
  return !!(promote?.enabled && promote.can_share && Object.keys(promote.links).length);
}

function PromoteCounts({ promote }: { promote: PromoteOut }) {
  return (
    <div className="space-y-2">
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs text-gray-700 [&_td]:px-2 [&_td]:py-1 [&_th]:px-2 [&_th]:py-1">
          <caption className="pb-2 text-left text-sm font-semibold text-gray-900">Share activity</caption>
          <thead className="border-b border-gray-200">
            <tr>
              <th scope="col">Network</th>
              <th scope="col">Opens (all time)</th>
              <th scope="col">Opens (30 days)</th>
              <th scope="col">Inquiries (all time)</th>
              <th scope="col">Inquiries (30 days)</th>
            </tr>
          </thead>
          <tbody>
            {promote.counts.map(({ network, opens, inquiries }) => (
              <tr key={network}>
                <th scope="row">{network === 'other' ? 'Other' : PROMOTE_NETWORKS[network]}</th>
                <td>{opens.all}</td>
                <td>{opens.d30}</td>
                <td>{inquiries.all.masked ? 'Hidden' : inquiries.all.value ?? '—'}</td>
                <td>{inquiries.d30.masked ? 'Hidden' : inquiries.d30.value ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-gray-600">{promote.rules}</p>
    </div>
  );
}
