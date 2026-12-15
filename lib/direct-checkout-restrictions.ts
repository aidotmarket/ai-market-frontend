import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

interface DirectCheckoutScope {
  buyerId: string;
  listingId: string;
  versionId?: string;
}

type Restriction = 'retired' | 'operator-hold';
const markerPattern = /^(?:retired|operator-hold):[a-f0-9]{64}(?![\s\S])/;
const memory = new Map<string, Set<string>>();

function fingerprint(parts: string[]): string {
  return bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(parts))));
}

function scopePrefix({ buyerId, listingId, versionId }: DirectCheckoutScope): string {
  return `direct-checkout-restrictions:v1:${fingerprint([buyerId, listingId, versionId ?? ''])}:`;
}

function remember(prefix: string, marker: string): void {
  const known = memory.get(prefix) ?? new Set<string>();
  known.add(marker);
  memory.set(prefix, known);
}

function record(scope: DirectCheckoutScope, requestId: string, restriction: Restriction): void {
  const prefix = scopePrefix(scope);
  const marker = `${restriction}:${fingerprint([prefix, requestId])}`;
  remember(prefix, marker);
  // Independent, additive markers need no storage read, replay update, or removal.
  try { sessionStorage.setItem(prefix + marker, '1'); } catch { /* Keep the restriction in this document. */ }
}

export function retireDirectCheckoutRequest(scope: DirectCheckoutScope, requestId: string): void {
  record(scope, requestId, 'retired');
}

export function holdDirectCheckoutRequest(scope: DirectCheckoutScope, requestId: string): void {
  record(scope, requestId, 'operator-hold');
}

/**
 * Reports restrictions on a specific replay and on starting a replacement for the scope.
 * An absent block grants no submission authority. The caller owns replay and consent.
 * Successful writes survive document return with retained session storage. If writes fail
 * or storage is erased, memory preserves known markers only for this document. A fresh
 * document with readable, empty storage cannot distinguish that loss from a clean start.
 */
export function readDirectCheckoutRestrictions(scope: DirectCheckoutScope, requestId?: string): {
  replayBlock: Restriction | 'storage-uncertain' | undefined;
  replacementBlock: 'operator-hold' | 'storage-uncertain' | undefined;
} {
  const prefix = scopePrefix(scope);
  let storageUncertain = false;
  try {
    const storage = sessionStorage;
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (key === null) storageUncertain = true;
      if (!key?.startsWith(prefix)) continue;
      const marker = key.slice(prefix.length);
      if (markerPattern.test(marker) && storage.getItem(key) === '1') remember(prefix, marker);
      else storageUncertain = true;
    }
  } catch {
    storageUncertain = true;
  }

  const known = memory.get(prefix);
  const request = requestId === undefined ? undefined : fingerprint([prefix, requestId]);
  const storageBlock = storageUncertain ? 'storage-uncertain' : undefined;
  let replayBlock: Restriction | 'storage-uncertain' | undefined;
  if (request !== undefined) {
    replayBlock = storageBlock;
    if (known?.has(`operator-hold:${request}`)) replayBlock = 'operator-hold';
    if (known?.has(`retired:${request}`)) replayBlock = 'retired';
  }
  const scopeHeld = known && [...known].some(marker => marker.startsWith('operator-hold:'));
  return { replayBlock, replacementBlock: scopeHeld ? 'operator-hold' : storageBlock };
}
