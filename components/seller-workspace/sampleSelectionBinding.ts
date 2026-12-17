import { readListingSource, type SourceRead } from '@/api/sellerListingSource';
import { useAuthStore } from '@/store/auth';

export type SampleSelectionBinding = { draftId: string; source: SourceRead };

export class SampleSelectionUnverified extends Error {
  constructor() {
    super('Could not verify the saved sample choice.');
  }
}

export async function assertCurrentSampleSource({draftId, source}: SampleSelectionBinding) {
  const saved = await readListingSource(draftId);
  if (saved.current_draft_id !== draftId || !saved.source?.connection_current ||
      saved.source.version !== source.version ||
      saved.source.content.connection_id !== source.content.connection_id ||
      saved.source.content.connection_version !== source.content.connection_version ||
      saved.source.content.version_mode !== source.content.version_mode)
    throw new SampleSelectionUnverified();
}

// Retain only the unresolved row number across a same-tab reload. Scope it to
// the signed-in seller and saved source. The local file stays in the picker.
function attemptKey({draftId, source}: SampleSelectionBinding) {
  const seller = useAuthStore.getState().user?.id;
  return seller && JSON.stringify(['seller-sample-attempt', seller, draftId,
    source.content.connection_id, source.content.connection_version, source.version]);
}

export function readSampleAttempt(binding: SampleSelectionBinding | undefined): number | null {
  if (!binding?.source.connection_current) return null;
  try {
    const key = attemptKey(binding);
    const raw = key ? sessionStorage.getItem(key) : null;
    const index = Number(raw);
    return raw !== null && Number.isInteger(index) && index >= 0 &&
      index < binding.source.content.objects.length ? index : null;
  } catch {
    return null;
  }
}

export function writeSampleAttempt(binding: SampleSelectionBinding, index: number | null) {
  try {
    const key = attemptKey(binding);
    if (!key) return;
    if (index === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, String(index));
  } catch {
    // The row still reports the outcome when tab storage is unavailable.
  }
}
