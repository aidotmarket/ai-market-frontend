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

// Tab storage contains row numbers only, scoped to the seller and saved source.
function sampleKey({draftId, source}: SampleSelectionBinding) {
  const seller = useAuthStore.getState().user?.id;
  return seller && JSON.stringify(['seller-sample-attempt', seller, draftId,
    source.content.connection_id, source.content.connection_version, source.version]);
}

type SampleState = {attempt: number | null; verified: number[]};
export function readSampleState(binding?: SampleSelectionBinding): SampleState {
  const empty = {attempt:null, verified:[]};
  if (!binding?.source.connection_current) return empty;
  try {
    const key = sampleKey(binding);
    const state = key ? JSON.parse(sessionStorage.getItem(key) ?? 'null') : null;
    const validIndex = (index: number) => Number.isInteger(index) && index >= 0 &&
      index < binding.source.content.objects.length;
    // Older tabs retain an unresolved attempt as a single number.
    const attempt = typeof state === 'number' ? state : state?.attempt;
    return {
      attempt:validIndex(attempt) ? attempt : null,
      verified:Array.isArray(state?.verified) ? state.verified.filter(validIndex) : [],
    };
  } catch {
    return empty;
  }
}

export function readSampleAttempt(binding: SampleSelectionBinding): number | null {
  return readSampleState(binding).attempt;
}

export function recordSampleOutcome(binding: SampleSelectionBinding, index: number,
  outcome: 'uploading' | 'removing' | 'verified' | 'cleared' | 'refused') {
  try {
    const key = sampleKey(binding);
    if (!key) return;
    const verified = new Set(readSampleState(binding).verified);
    if (outcome === 'verified') verified.add(index);
    if (outcome === 'uploading' || outcome === 'cleared') verified.delete(index);
    const attempt = outcome === 'uploading' || outcome === 'removing' ? index : null;
    // Persist verification and retire its pending attempt in the same update.
    if (attempt !== null || verified.size) sessionStorage.setItem(key, JSON.stringify({attempt, verified:[...verified]}));
    else sessionStorage.removeItem(key);
  } catch {
    // The mounted row still reports a verified upload if tab storage is unavailable.
  }
}
