import { formatBytes } from '@/lib/formatBytes';
import type { ListingDetail } from '@/types';

export type PublicSampleFile = {
  index: number;
  key_basename: string;
  size: number;
  binding: 'manifest' | 'etag_md5' | 'size_only';
  state: 'available' | 'unavailable';
  url: string;
};

export type ListingWithSamples = ListingDetail & {
  sample_files?: PublicSampleFile[] | null;
};

const bindingLabels = {
  manifest: 'verified: part of the published dataset',
  etag_md5: 'checksum-matched copy',
  size_only: 'copy provided by the seller',
};

export default function SampleFiles({ files }: {
  files: PublicSampleFile[] | null | undefined;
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
