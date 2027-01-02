import { useEffect, useRef, useState } from 'react';
import { useAllAILocale } from '@/components/allai/AllAIContext';
import { editionCopy } from '@/lib/i18n/workspace-editions';
import { realVersionName, workspaceEditionsEnabled } from '@/lib/workspaceEditions';
import { formatPublishedDate } from '@/lib/format';

interface PublicEdition {
  version_id: string;
  version_label: string | null;
  published_at: string | null;
  status: 'active' | 'superseded';
  release_notes: string | null;
  release_channel: string | null;
  supersedes_version_id: string | null;
  object_count: number;
  total_size_bytes: number;
}

const count = (value: number) => Number.isSafeInteger(value) && value >= 0;
const versionId = (value: string) => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const nullableText = (value: unknown) => value === null || typeof value === 'string';

export function parseEditions(data: unknown, listingId: string) {
  const result = data as { listing_id: string; versions: PublicEdition[] };
  if (result?.listing_id !== listingId || !Array.isArray(result.versions)) return;
  const versions = new Map<string, PublicEdition>();
  for (const row of result.versions) {
    if (!row || !versionId(row.version_id) || versions.has(row.version_id) ||
        !nullableText(row.version_label) || !nullableText(row.release_notes) ||
        (row.release_notes !== null && [...row.release_notes].length > 2000) ||
        (row.supersedes_version_id !== null && !versionId(row.supersedes_version_id)) ||
        ![null, 'stable', 'beta', 'deprecated'].includes(row.release_channel) ||
        !count(row.object_count) || !count(row.total_size_bytes) ||
        (row.status !== 'active' && row.status !== 'superseded') ||
        (row.published_at !== null && (typeof row.published_at !== 'string' || !Number.isFinite(Date.parse(row.published_at))))) return;
    versions.set(row.version_id, row);
  }
  return versions;
}

async function readEditions(id: string) {
  const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000';
  const response = await fetch(`${base}/api/v1/public/listings/${encodeURIComponent(id)}/editions`, {
    cache: 'no-store', credentials: 'omit',
  });
  if (response.ok) return parseEditions(await response.json(), id);
}

export function useListingEditions(listingId?: string) {
  const locale = useAllAILocale();
  const copy = editionCopy(locale);
  const enabled = workspaceEditionsEnabled();
  const request = useRef<{ id: string; promise: ReturnType<typeof readEditions> } | null>(null);
  const [result, setResult] = useState<{ id: string; rows: Awaited<ReturnType<typeof readEditions>> }>();
  useEffect(() => {
    if (!enabled || !listingId) return;
    // Keep the same request through effect replays and version selection.
    if (request.current?.id !== listingId) {
      request.current = { id: listingId, promise: readEditions(listingId).catch(() => undefined) };
    }
    let active = true;
    request.current.promise.then(rows => {
      if (active) setResult({ id: listingId, rows });
    });
    return () => { active = false; };
  }, [enabled, listingId]);

  function label(name?: string | null, date?: string | null) {
    const real = realVersionName(name);
    if (real || !date || !Number.isFinite(Date.parse(date))) return real;
    const formatted = locale === 'zh-Hans'
      ? new Date(date).toLocaleDateString('zh-CN', { dateStyle: 'long', timeZone: 'UTC' })
      : formatPublishedDate(date);
    return copy.version(formatted);
  }
  return { copy, label, rows: enabled && result?.id === listingId ? result?.rows : undefined };
}
