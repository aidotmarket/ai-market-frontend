'use client';

import { useState, type MouseEvent } from 'react';

const formats = { pdf: 'PDF', md: 'Markdown', json: 'JSON' };
type Format = keyof typeof formats;

const unavailable = 'This sheet is no longer available.';
const retry = 'The sheet could not be downloaded. Please try again.';
const unsupported = "The PDF is not available for this listing's language yet. Use Markdown or JSON.";

function downloadName(disposition: string | null, slug: string, format: Format) {
  const extended = disposition?.match(/(?:^|;)\s*filename\*\s*=\s*UTF-8'[^']*'([^;\s]+)/i);
  let name: string | undefined;
  if (extended) {
    try {
      name = decodeURIComponent(extended[1]);
    } catch {
      // A malformed extended name can still have a plain filename fallback.
    }
  }
  const plain = disposition?.match(/(?:^|;)\s*filename\s*=\s*(?:"([^"]+)"|([^;"]+))/i);
  name = (name ?? plain?.[1] ?? plain?.[2])?.trim();
  if (name && !/[\\/\x00-\x1f\x7f]/.test(name) && name !== '.' && name !== '..') return name;
  return `${slug}-procurement-sheet.${format}`;
}

async function download(url: string, format: Format, slug: string) {
  const response = await fetch(url, { credentials: 'omit', cache: 'no-store' });
  if (response.status === 404) return unavailable;
  if (response.status === 422 && format === 'pdf') {
    const error = await response.json();
    if (error?.detail?.code === 'PROCUREMENT_PDF_UNSUPPORTED_SCRIPT') {
      return unsupported;
    }
  }
  if (!response.ok) return retry;
  const blob = await response.blob();
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = downloadName(response.headers.get('Content-Disposition'), slug, format);
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
  return '';
}

export default function ProcurementDownload({ listingId, slug }: { listingId: string; slug: string }) {
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState<Format | null>(null);
  const api = (process.env.NEXT_PUBLIC_API_URL || 'https://api.ai.market').replace(/\/$/, '');
  const sheet = `${api}/api/v1/public/listings/${encodeURIComponent(listingId)}/procurement-sheet`;

  async function onDownload(event: MouseEvent<HTMLAnchorElement>, format: Format) {
    if (event.ctrlKey || event.shiftKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    if (pending) return;
    setPending(format);
    setMessage('');
    try {
      setMessage(await download(event.currentTarget.href, format, slug));
    } catch {
      setMessage(retry);
    } finally {
      setPending(null);
    }
  }

  return <section aria-label="Download for procurement" className="space-y-2">
    <h3 className="text-sm font-semibold text-gray-900">Download for procurement</h3>
    <div className="flex flex-wrap gap-2">
      {(Object.keys(formats) as Format[]).map(format => <a key={format}
        href={`${sheet}?format=${format}`} onClick={event => onDownload(event, format)}
        aria-disabled={pending !== null}
        className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-indigo-200 bg-white px-3 text-sm font-semibold text-indigo-700 hover:bg-indigo-50 focus-visible:outline-2 focus-visible:outline-indigo-700">
        <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" className="size-4">
          <path strokeLinecap="round" strokeLinejoin="round" d="M10 2v10m-4-4 4 4 4-4M3 12v4h14v-4" />
        </svg>
        {formats[format]}
      </a>)}
    </div>
    <p role="status" className="text-sm text-gray-800 empty:m-0">{pending ? `Downloading ${formats[pending]}…` : message}</p>
  </section>;
}
