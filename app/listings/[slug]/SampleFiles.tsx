'use client';

import {useState} from 'react';
import { formatBytes } from '@/lib/formatBytes';
import type { ListingDetail } from '@/types';

type SampleFile<Binding extends string> = {
  index: number;
  key_basename: string;
  size: number;
  binding: Binding;
  state: 'available' | 'unavailable';
  url: string;
};

// Gate 2 §4.2a/§4.5: page-local extensions of the public API carriers.
export type ListingWithSamples = ListingDetail & {
  sample_files?: SampleFile<'manifest'>[] | null;
  approved_presentation?: NonNullable<ListingDetail['approved_presentation']> & {
    sample_files?: SampleFile<'etag_md5' | 'size_only'>[] | null;
  };
};

const bindingLabels = {
  manifest: 'verified: part of the published dataset',
  etag_md5: 'checksum-matched copy',
  size_only: 'copy provided by the seller',
};

export default function SampleFiles({ files }: {
  files: SampleFile<keyof typeof bindingLabels>[] | null | undefined;
}) {
  if (!files?.length) return null;

  if (!files.some((file) => file.state === 'available')) {
    return (
      <p className="rounded-xl border border-gray-200 p-6 text-sm text-gray-600">
        The seller’s sample is currently unavailable.
      </p>
    );
  }

  return (
    <section id="listing-sample-files" aria-labelledby="free-sample-heading" className="scroll-mt-24 rounded-xl border border-gray-200 p-6">
      <h2 id="free-sample-heading" className="text-lg font-semibold">Free sample: {files.length} files</h2>
      <p className="mt-2 text-sm text-gray-600">Sample files are part of the purchased set and free to download.</p>
      <ul className="mt-4 space-y-3">
        {files.map((file) => (
          <li key={file.index} className="text-sm">
            {file.state === 'available' ? (
              <a href={file.url} download className="break-all text-indigo-700 underline">{file.key_basename}</a>
            ) : (
              <><span className="break-all">{file.key_basename}</span> <span className="text-gray-600">(sample unavailable)</span></>
            )}
            <span className="ml-2 text-gray-600">{formatBytes(file.size)}</span>
            <p className="mt-1 text-gray-600">{bindingLabels[file.binding]}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function EstateSampleLink({listingId, name}: {listingId: string; name: 'sample.txt' | 'sample.csv'}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  async function download() {
    if (busy) return;
    setBusy(true);
    setError(false);
    try {
      const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000';
      const response = await fetch(`${base}/api/v1/public/listings/${encodeURIComponent(listingId)}/sample/0`, {cache: 'no-store'});
      const mediaType = name === 'sample.csv' ? 'text/csv' : 'text/plain';
      if (!response.ok || response.headers.get('content-type')?.split(';')[0] !== mediaType) throw new Error();
      const url = URL.createObjectURL(await response.blob());
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = name;
      document.body.append(anchor);
      try {anchor.click();}
      finally {anchor.remove();window.setTimeout(() => URL.revokeObjectURL(url), 1000);}
    } catch {setError(true);}
    finally {setBusy(false);}
  }
  return <section aria-label="Free sample">
    {error && <p role="alert">We could not download the sample. The listing may have changed. Try again or refresh the listing.</p>}
    <button className="underline" type="button" disabled={busy} onClick={() => void download()}>
      {busy ? 'Downloading sample…' : error ? 'Try downloading again' : `Download ${name}`}
    </button>
  </section>;
}
