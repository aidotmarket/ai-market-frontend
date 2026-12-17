import { readListingSource, type SourceRead } from '@/api/sellerListingSource';
import { useAuthStore } from '@/store/auth';

export type SampleSelectionBinding = { draftId: string; source: SourceRead };

export class SampleSelectionUnverified extends Error {
  constructor() {
    super('Could not verify the saved sample choice.');
  }
}

export class SampleSourceChanged extends SampleSelectionUnverified {}

export async function assertCurrentSampleSource({draftId, source}: SampleSelectionBinding) {
  const saved = await readListingSource(draftId);
  if (saved.current_draft_id !== draftId || !saved.source?.connection_current ||
      saved.source.version !== source.version ||
      saved.source.content.connection_id !== source.content.connection_id ||
      saved.source.content.connection_version !== source.content.connection_version ||
      saved.source.content.version_mode !== source.content.version_mode)
    throw new SampleSourceChanged();
}

// Only unresolved attempts survive a remount, scoped to the seller and saved source.
function sampleKey({draftId, source}: SampleSelectionBinding) {
  const seller = useAuthStore.getState().user?.id;
  return seller && JSON.stringify(['seller-sample-attempt', seller, draftId,
    source.content.connection_id, source.content.connection_version, source.version]);
}

export function readSampleAttempt(binding?: SampleSelectionBinding): number | null {
  if (!binding?.source.connection_current) return null;
  try {
    const key = sampleKey(binding);
    const state = key ? JSON.parse(sessionStorage.getItem(key) ?? 'null') : null;
    // Older tabs can have an object containing the unresolved attempt.
    const attempt = typeof state === 'number' ? state : state?.attempt;
    return Number.isInteger(attempt) && attempt >= 0 && attempt < binding.source.content.objects.length
      ? attempt : null;
  } catch {
    return null;
  }
}

export function writeSampleAttempt(binding: SampleSelectionBinding, index: number | null) {
  try {
    const key = sampleKey(binding);
    if (!key) return;
    if (index !== null) sessionStorage.setItem(key, JSON.stringify(index));
    else sessionStorage.removeItem(key);
  } catch {
    // The mounted editor still tracks the attempt if tab storage is unavailable.
  }
}
