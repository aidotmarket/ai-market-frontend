'use client';

import VectoraizImport from '@/components/seller-workspace/VectoraizImport';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useAuthStore } from '@/store/auth';
import { loadGatewayAccess, sellerSetupSteps, useGatewayOnboardingExposure, useGatewayVisit } from '@/lib/gateway-access';
import SellerSetupPanel from '@/components/gateways/SellerSetupPanel';
import OnboardingChecklist from '@/components/gateways/OnboardingChecklist';
import { gatewayErrorCode } from '@/api/gatewayDelivery';
import { belowListingStorageMinimum, belowPublicListingFloor, listingPriceCents, publicListingFloorEnabled, publicListingPriceCopy, publicPriceRefusal } from '@/lib/public-listing-price';
import { useAllAILocale } from '@/components/allai/AllAIContext';
import { createDraftListing } from '@/api/listings';
import { acknowledgeGatewayIdentity, describeGatewayFile, gatewayChecklistRequestError, gatewayErrorDetails, getGatewayFile, getSellerGateway, listGatewayFiles, listReceivedMessages, patchSellerGateway, revokeSellerGateway, saveGatewayListingSource, startDoorCheck } from '@/api/sellerGateways';
import { blockerMessage, dateLabel, DESCRIPTION_CONFIRMATION, GATEWAY_REMOVAL_EFFECT, doorCheckWaitMessage, doorFailure, fileSizeLabel, fileStatusLabel, fileTypeLabel, gatewaySummary } from '@/components/gateways/presentation';
import { gatewayListingMetadata, isTableMember } from '@/components/gateways/fileMetadata';
import type { GatewayFile, GatewayMessageType, ReceivedMessage, SellerGateway } from '@/types/sellerGateway';
import SellerTermsRefusalNotice from '@/components/legal/SellerTermsRefusalNotice';
import { discardTermsReturnStash, SELLER_TERMS_COPY, sellerTermsRefusal, stashForTermsReturn, takeTermsReturnStash, type SellerTermsRefusal } from '@/lib/seller-terms-refusal';

const MESSAGE_TYPES: GatewayMessageType[] = ['hello', 'inventory', 'description', 'receipt', 'canary_result', 'offer_ack', 'prepare_ack', 'revocation_ack', 'error'];
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

type ListingError = { message: string; terms?: SellerTermsRefusal; price?: boolean };

function listingFailure(cause: unknown): ListingError {
  const terms = sellerTermsRefusal(cause);
  if (terms) return { message: terms === 'acceptance_required' ? SELLER_TERMS_COPY.draftAcceptanceRequired : SELLER_TERMS_COPY.draftCheckUnavailable, terms };
  return { message: 'We could not save the draft. Check your file selection and try again.' };
}

// The draft form is unsaved until the draft exists, so it survives the Terms round trip here.
type GatewayDraftInput = { title: string; description: string; price: string; fileIds: string[] };
const termsDraftKey = (account: string, gatewayId: string) => `seller-terms-gateway-draft:${account}:${gatewayId}`;
function gatewayDraftInput(value: unknown): GatewayDraftInput | null {
  const input = value !== null && typeof value === 'object' ? value as Record<string, unknown> : null;
  return input && typeof input.title === 'string' && typeof input.description === 'string' && typeof input.price === 'string'
    && Array.isArray(input.fileIds) && input.fileIds.every(fileId => typeof fileId === 'string')
    ? { title: input.title, description: input.description, price: input.price, fileIds: input.fileIds as string[] } : null;
}

export default function GatewayPage() {
  const { id } = useParams<{ id: string }>();
  const visit = useGatewayVisit();
  const { hydrated, isAuthenticated } = useAuthStore();
  if (!hydrated) return <p role="status">Checking your sign-in…</p>;
  if (!isAuthenticated) return <p>Please sign in to continue. <Link href={`/login?redirect=${encodeURIComponent(`/dashboard/gateways/${encodeURIComponent(id)}`)}`}>Sign in</Link></p>;
  return <GatewayDetail key={`${visit}:${id}`} id={id} />;
}

function GatewayDetail({ id }: { id: string }) {
  const floorEnabled = publicListingFloorEnabled();
  const locale = useAllAILocale();
  const priceCopy = publicListingPriceCopy[locale];
  const router = useRouter();
  const account = useAuthStore(state => state.user?.id);
  // Read at load time without restarting the load when the store re-renders.
  const accountRef = useRef(account);
  accountRef.current = account;
  const onboardingEnabled = useGatewayOnboardingExposure(id);
  const [exposureLost, setExposureLost] = useState(false);
  const [checklistRefresh, setChecklistRefresh] = useState(0);
  const refreshChecklist = useCallback(() => setChecklistRefresh(value => value + 1), []);
  const loseExposure = useCallback(() => setExposureLost(true), []);
  const showChecklist = onboardingEnabled && !exposureLost;
  const [reload, setReload] = useState(0);
  const [state, setState] = useState<'loading' | 'ready' | 'setup' | 'unavailable' | 'error'>('loading');
  const [missingSteps, setMissingSteps] = useState<string[]>([]);
  const [gateway, setGateway] = useState<SellerGateway | null>(null);
  const [files, setFiles] = useState<GatewayFile[]>([]);
  const [fileCursor, setFileCursor] = useState<string | null>(null);
  const [messages, setMessages] = useState<ReceivedMessage[]>([]);
  const [messageCursor, setMessageCursor] = useState<string | null>(null);
  const [messageError, setMessageError] = useState<string | null>(null);
  const [messagesPending, setMessagesPending] = useState(false);
  const [messageType, setMessageType] = useState<GatewayMessageType | ''>('');
  const [name, setName] = useState('');
  const [doorUrl, setDoorUrl] = useState('');
  const [ackChecked, setAckChecked] = useState(false);
  const [identityActionRequired, setIdentityActionRequired] = useState(false);
  const ackInFlight = useRef(false);
  // The key of draft input stored on a Terms refusal, so later edits replace it.
  const keptDraftKey = useRef<string | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [openOrders, setOpenOrders] = useState<number | null>(null);
  const [confirmFile, setConfirmFile] = useState<GatewayFile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [doorError, setDoorError] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [selectedFileIds, setSelectedFileIds] = useState<string[]>([]);
  const [showListingForm, setShowListingForm] = useState(false);
  const [listingTitle, setListingTitle] = useState('');
  const [listingDescription, setListingDescription] = useState('');
  const [listingPrice, setListingPrice] = useState('');
  const cents = listingPriceCents(listingPrice);
  const admissibleDraftPrice = cents !== undefined && !belowListingStorageMinimum(cents);
  const [listingError, setListingError] = useState<ListingError | null>(null);
  const [creatingListing, setCreatingListing] = useState(false);
  const [draftListingId, setDraftListingId] = useState<string | null>(null);
  // Restored selections that were not in the first page of files on return.
  const [filesNotRestored, setFilesNotRestored] = useState(false);
  const alive = useRef(true);
  const currentId = useRef(id);
  // A fresh read owns its rows, cursor, error and in-flight pagination.
  const messageRead = useRef<{ pending: boolean; cursor: string | null } | null>(null);
  const doorRun = useRef(0);
  const doorWaitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fileRuns = useRef(new Map<string, number>());
  const fileRetryDelay = useRef(new Map<string, number>());
  const isCurrent = useCallback((requestId: string) => alive.current && currentId.current === requestId, []);

  const updateFile = useCallback((file: GatewayFile) => {
    setFiles(current => current.map(item => item.file_id === file.file_id ? file : item));
  }, []);

  const loadMessages = useCallback(async (cursor?: string, type: GatewayMessageType | '' = '') => {
    if (!isCurrent(id)) return;
    let read = messageRead.current;
    if (cursor) {
      if (!read || read.pending || read.cursor !== cursor) return;
    } else {
      read = { pending: false, cursor: null };
      messageRead.current = read;
      setMessages([]);
      setMessageCursor(null);
    }
    const owner = read;
    const ownsRead = () => isCurrent(id) && messageRead.current === owner;
    owner.pending = true;
    setMessagesPending(true);
    setMessageError(null);
    try {
      const page = await listReceivedMessages(id, cursor, 100, type || undefined);
      if (!ownsRead()) return;
      setMessages(current => cursor ? [...current, ...page.messages] : page.messages);
      owner.cursor = page.next_cursor;
      setMessageCursor(page.next_cursor);
    } catch {
      if (ownsRead()) setMessageError(cursor ? 'We could not load more messages. Try again.' : 'We could not load messages. Reload the support log.');
    } finally {
      if (ownsRead()) {
        owner.pending = false;
        setMessagesPending(false);
      }
    }
  }, [id, isCurrent]);

  const pollDoor = useCallback((delay = 2) => {
    if (!alive.current || currentId.current !== id) return;
    if (doorWaitTimer.current) clearTimeout(doorWaitTimer.current);
    const run = ++doorRun.current;
    const deadline = Date.now() + 30_000;
    async function poll() {
      let refreshFailed = false;
      while (alive.current && currentId.current === id && doorRun.current === run) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        const refreshDue = delay * 1000 <= remaining;
        await new Promise<void>(resolve => { doorWaitTimer.current = setTimeout(resolve, Math.min(delay * 1000, remaining)); });
        doorWaitTimer.current = null;
        if (!alive.current || currentId.current !== id || doorRun.current !== run) return;
        if (!refreshDue) break;
        try {
          const result = await getSellerGateway(id);
          if (!alive.current || currentId.current !== id || doorRun.current !== run) return;
          setGateway(result);
          if (result.door_check.state !== 'pending') { setDoorError(null); return; }
          refreshFailed = false;
        } catch {
          refreshFailed = true;
        }
        delay = 2;
      }
      if (alive.current && currentId.current === id && doorRun.current === run) setDoorError(refreshFailed ? 'The address check could not be refreshed. Try again.' : 'The check is still pending. Refresh to see its result.');
    }
    void poll();
  }, [id]);

  useEffect(() => {
    currentId.current = id;
    alive.current = true;
    let cancelled = false;
    messageRead.current = null;
    setMessageError(null); setMessagesPending(false);
    setState('loading'); setGateway(null); setFiles([]); setFileCursor(null); setMessages([]); setMessageCursor(null);
    setName(''); setDoorUrl(''); setMessageType(''); setError(null); setDoorError(null); setFileError(null);
    setAckChecked(false); setConfirmRevoke(false); setOpenOrders(null); setConfirmFile(null);
    setSelectedFileIds([]); setShowListingForm(false); setListingTitle(''); setListingDescription(''); setListingPrice(''); setListingError(null); setCreatingListing(false); setDraftListingId(null); setFilesNotRestored(false);
    fileRetryDelay.current.clear();
    async function load() {
      try {
        const access = await loadGatewayAccess();
        if (cancelled || !isCurrent(id)) return;
        if (access.state !== 'ready') {
          if (access.state === 'setup') setMissingSteps(access.missingSteps);
          setState(access.state);
          return;
        }
        const [item, filePage] = await Promise.all([getSellerGateway(id), listGatewayFiles(id)]);
        if (cancelled || !isCurrent(id)) return;
        setGateway(item); setName(item.name); setDoorUrl(item.door_url ?? '');
        setFiles(filePage.files); setFileCursor(filePage.next_cursor); setState('ready');
        const owner = accountRef.current;
        const returned = owner ? gatewayDraftInput(takeTermsReturnStash(termsDraftKey(owner, id))) : null;
        if (returned) {
          const loaded = new Set(filePage.files.filter(file => file.offerable).map(file => file.file_id));
          setListingTitle(returned.title); setListingDescription(returned.description); setListingPrice(returned.price);
          const restored = returned.fileIds.filter(fileId => loaded.has(fileId));
          setSelectedFileIds(restored);
          setFilesNotRestored(restored.length < returned.fileIds.length);
          setShowListingForm(true);
        }
        if (item.door_check.state === 'pending') pollDoor();
        await loadMessages();
      } catch (cause) {
        if (cancelled || !isCurrent(id)) return;
        const steps = sellerSetupSteps(cause);
        if (steps !== null) { setMissingSteps(steps); setState('setup'); }
        else setState(gatewayErrorCode(cause) === 'gateway_disabled' ? 'unavailable' : 'error');
      }
    }
    void load();
    return () => { cancelled = true; messageRead.current = null; alive.current = false; doorRun.current++; if (doorWaitTimer.current) clearTimeout(doorWaitTimer.current); doorWaitTimer.current = null; fileRuns.current.clear(); };
  }, [id, isCurrent, loadMessages, pollDoor, reload]);

  useEffect(() => {
    if (state !== 'ready') return;
    for (const file of files) {
      if (file.description.state !== 'requested' || fileRuns.current.has(file.file_id)) continue;
      const run = Date.now() + Math.random();
      fileRuns.current.set(file.file_id, run);
      async function poll() {
        let delay = fileRetryDelay.current.get(file.file_id) ?? 10;
        while (alive.current && fileRuns.current.get(file.file_id) === run) {
          await wait(delay * 1000);
          if (!alive.current || fileRuns.current.get(file.file_id) !== run) break;
          try {
            const response = await getGatewayFile(id, file.file_id);
            if (!alive.current || currentId.current !== id || fileRuns.current.get(file.file_id) !== run) break;
            updateFile(response.data);
            if (response.data.description.state !== 'requested') { refreshChecklist(); break; }
            delay = response.retryAfter ?? 10;
          } catch { if (isCurrent(id) && fileRuns.current.get(file.file_id) === run) setFileError('We could not refresh the file. Try again.'); break; }
        }
        if (fileRuns.current.get(file.file_id) === run) fileRuns.current.delete(file.file_id);
      }
      void poll();
    }
  }, [files, id, isCurrent, refreshChecklist, state, updateFile]);

  async function saveName() {
    const requestId = id;
    setError(null);
    if (!name.trim() || name.length > 80) { setError('Enter a name of 1 to 80 characters.'); return; }
    try { const result = await patchSellerGateway(requestId, { name: name.trim() }); if (isCurrent(requestId)) setGateway(result); }
    catch { if (isCurrent(requestId)) setError('We could not save the name. Try again.'); }
  }
  async function saveDoor() {
    const requestId = id;
    setDoorError(null);
    if (doorUrl && !doorUrl.startsWith('https://')) { setDoorError('Use an https URL.'); return; }
    try {
      const result = await patchSellerGateway(requestId, { door_url: doorUrl || null });
      if (!isCurrent(requestId)) return;
      setGateway(result); setDoorUrl(result.door_url ?? '');
      refreshChecklist();
      if (result.door_check.state === 'pending') pollDoor();
      else { doorRun.current++; if (doorWaitTimer.current) clearTimeout(doorWaitTimer.current); doorWaitTimer.current = null; }
    } catch (cause) {
      if (!isCurrent(requestId)) return;
      setDoorError(({
        door_url_not_https: 'Use an https URL.',
        door_url_invalid: 'Enter a valid public download address.',
        stable_door_required: 'Use a permanent HTTPS download address. Ask your IT team to replace the temporary address.',
      } as Record<string, string>)[gatewayErrorCode(cause) ?? ''] ?? 'We could not save the download address. Try again.');
    }
  }
  async function checkDoor() {
    const requestId = id;
    setDoorError(null);
    try {
      const started = await startDoorCheck(requestId);
      if (!isCurrent(requestId)) return;
      setGateway(current => current ? { ...current, door_check: started.data.door_check } : current);
      if (started.data.door_check.state === 'pending') pollDoor(started.retryAfter ?? 2);
      else { doorRun.current++; if (doorWaitTimer.current) clearTimeout(doorWaitTimer.current); doorWaitTimer.current = null; }
    } catch (cause) {
      if (!isCurrent(requestId)) return;
      const { code, resetAt } = gatewayChecklistRequestError(cause);
      setDoorError(code === 'door_check_rate_limited' ? doorCheckWaitMessage(resetAt)
        : code === 'door_url_missing' ? 'Add a public download address before running a check.'
          : 'The address check could not start. Try again.');
    }
  }
  async function acknowledge() {
    if (!ackChecked || ackInFlight.current) return;
    const requestId = id;
    ackInFlight.current = true;
    setError(null);
    try {
      const result = await acknowledgeGatewayIdentity(requestId);
      if (isCurrent(requestId)) {
        setGateway(result); setAckChecked(false); setIdentityActionRequired(false); refreshChecklist();
      }
    }
    catch { if (isCurrent(requestId)) setError('We could not save your acknowledgement. Try again.'); }
    finally { ackInFlight.current = false; }
  }
  async function revoke(confirmed = false) {
    const requestId = id;
    setError(null);
    try {
      await revokeSellerGateway(requestId, confirmed);
      if (!isCurrent(requestId)) return;
      refreshChecklist();
      doorRun.current++;
      if (doorWaitTimer.current) clearTimeout(doorWaitTimer.current);
      doorWaitTimer.current = null;
      try { const result = await getSellerGateway(requestId); if (!isCurrent(requestId)) return; setGateway(result); }
      catch { if (!isCurrent(requestId)) return; setGateway(current => current ? { ...current, status: 'revoked', status_reason: null, blockers: [{ code: 'gateway_revoked' }], can_publish: false } : current); }
      setConfirmRevoke(false); setOpenOrders(null);
    } catch (cause) {
      if (!isCurrent(requestId)) return;
      if (gatewayErrorCode(cause) === 'gateway_has_open_orders') {
        setOpenOrders(gatewayErrorDetails(cause)?.open_order_count ?? gateway?.open_order_count ?? 0);
      } else setError('We could not revoke this gateway. Try again.');
    }
  }
  async function describe() {
    if (!confirmFile) return;
    const requestId = id;
    setFileError(null);
    try {
      const response = await describeGatewayFile(requestId, confirmFile.file_id);
      if (!isCurrent(requestId)) return;
      fileRetryDelay.current.set(confirmFile.file_id, response.retryAfter ?? 10);
      updateFile(response.data);
      refreshChecklist();
      setConfirmFile(null);
    }
    catch (cause) {
      if (!isCurrent(requestId)) return;
      setFileError(({
        gateway_offline: 'The gateway is offline. Reconnect it and try again.',
        already_described: 'A description already exists. Reload the files to see it.',
        confirmation_required: 'Confirm the description before requesting it.',
      } as Record<string, string>)[gatewayErrorCode(cause) ?? ''] ?? 'We could not request the description. Try again.');
    }
  }

  // Input kept for the Terms return is replaced by the seller's latest edit, so it comes back as last entered.
  function keepEditedTermsInput(change: Partial<GatewayDraftInput>) {
    const kept = account ? termsDraftKey(account, id) : null;
    if (!kept || keptDraftKey.current !== kept) return;
    stashForTermsReturn(kept, { title: listingTitle, description: listingDescription, price: listingPrice, fileIds: selectedFileIds, ...change } satisfies GatewayDraftInput);
  }

  async function createListing(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await submitListing();
  }

  async function submitListing() {
    if (creatingListing || gateway?.status === 'revoked') return;
    const selectedFiles = selectedFileIds.map(fileId => files.find(file => file.file_id === fileId)).filter((file): file is GatewayFile => !!file && file.offerable);
    const title = listingTitle.trim();
    const description = listingDescription.trim();
    if (cents === undefined) {
      setListingError({ message: floorEnabled ? priceCopy.amountFormat : priceCopy.legacyAmountFormat, price: true });
      return;
    }
    if (floorEnabled && !admissibleDraftPrice) {
      setListingError({ message: priceCopy.gatewayDraftPrice, price: true });
      return;
    }
    if (selectedFiles.length < 1 || selectedFiles.length > 200 || title.length < 3 || title.length > 255 || description.length < 10 || !admissibleDraftPrice) {
      setListingError({ message: 'Select 1 to 200 files that are ready to list. Enter a title of 3–255 characters, a description of at least 10 characters, and a price of $0 or at least $25.' });
      return;
    }
    const requestId = id;
    // A Terms notice stays mounted, its retry disabled, until this attempt settles, so focus is kept.
    setCreatingListing(true); setListingError(current => current?.terms ? current : null);
    try {
      const created = !draftListingId;
      const listingId = draftListingId ?? (await createDraftListing({
        title, description, price: cents / 100, model_provider: 'anthropic', listing_type: 'raw',
        ...gatewayListingMetadata(selectedFiles),
      })).id;
      if (created && account) { discardTermsReturnStash(termsDraftKey(account, requestId)); keptDraftKey.current = null; }
      if (!isCurrent(requestId)) return;
      setListingError(null); setFilesNotRestored(false);
      setDraftListingId(listingId);
      await saveGatewayListingSource(listingId, { type: 'gateway', gateway_id: requestId, file_ids: selectedFiles.map(file => file.file_id) });
      if (isCurrent(requestId)) router.push(`/dashboard/listings/${encodeURIComponent(listingId)}/edit`);
    } catch (cause) {
      if (!isCurrent(requestId)) return;
      const refusal = publicPriceRefusal(cause, priceCopy);
      const failure = refusal ? {message: refusal, price: true} : listingFailure(cause);
      if (failure.terms === 'acceptance_required' && account && !draftListingId) {
        keptDraftKey.current = termsDraftKey(account, requestId);
        stashForTermsReturn(keptDraftKey.current, { title: listingTitle, description: listingDescription, price: listingPrice, fileIds: selectedFileIds } satisfies GatewayDraftInput);
      }
      setListingError(failure);
    } finally { if (isCurrent(requestId)) setCreatingListing(false); }
  }

  if (state === 'loading') return <p>Loading…</p>;
  if (state === 'setup') return showChecklist
    ? <OnboardingChecklist gatewayId={id} files={files} onExposureLost={loseExposure} />
    : <SellerSetupPanel missingSteps={missingSteps} />;
  if (state === 'unavailable' || state === 'error' || !gateway) return <div className="space-y-2">
    <p role="alert">We could not open this gateway. Retry to check the connection or return to your gateways.</p>
    <button type="button" className="rounded border px-3 py-2" onClick={() => setReload(value => value + 1)}>Reload gateway</button>{' '}
    <Link href="/dashboard/gateways" className="underline">View gateways</Link>
  </div>;
  const sortedMessages = [...messages].sort((a, b) => a.seq - b.seq);
  const removed = gateway.status === 'revoked' || gateway.blockers.some(blocker => blocker.code === 'gateway_revoked');
  return <div className="min-w-0 space-y-8 [overflow-wrap:anywhere]">
    <VectoraizImport mode="gateway" gatewayId={id} />
    <Link href="/dashboard/gateways" className="text-indigo-700 underline">Back to gateways</Link>
    <header><h1 className="text-2xl font-semibold">{gateway.name}</h1><p>{gatewaySummary(gateway)}</p><p>Last connected {dateLabel(gateway.last_seen_at)}</p><p>{gateway.listing_count} listings · {gateway.open_order_count} open orders</p>
      <details><summary>Gateway details for your IT team</summary><p>Installed version {gateway.version ?? 'unknown'}. Minimum supported version {gateway.minimum_version}.</p></details>
    </header>
    {error && <p role="alert" className="text-red-700">{error}</p>}
    {removed ? (
      <section>
        <h2 className="text-xl font-semibold">Readiness</h2>
        <p>{blockerMessage({ code: 'gateway_revoked' }, files)}</p>
      </section>
    ) : showChecklist ? <OnboardingChecklist gatewayId={id} files={files} refreshVersion={checklistRefresh}
      onExposureLost={loseExposure} onIdentityActionRequired={setIdentityActionRequired} /> :
      <section><h2 className="text-xl font-semibold">Readiness</h2>{gateway.blockers.length ? <ul className="list-disc pl-6">{gateway.blockers.map((blocker, index) => <li key={`${blocker.code}-${blocker.file_id ?? index}`}>{blockerMessage(blocker, files)}</li>)}</ul> : <p>Choose files below to create a draft.</p>}</section>}
    {gateway.status !== 'revoked' && <>
      <section className="space-y-3"><h2 className="text-xl font-semibold">Settings</h2>
        <label className="block">Gateway name <input className="block w-full rounded border p-2" maxLength={80} value={name} onChange={event => setName(event.target.value)} /></label>
        <button type="button" className="rounded border px-3 py-2" onClick={saveName}>Save name</button>
        <details id="download-address" open={!!doorError || undefined} className="space-y-2">
          <summary>Show download address</summary>
          <label className="block">Public download address <input className="block w-full rounded border p-2" type="url" value={doorUrl} onChange={event => setDoorUrl(event.target.value)} placeholder="https://downloads.example.com" /></label>
          <p>After you change the address, wait for the new check before publishing.</p>
          <button type="button" className="rounded border px-3 py-2" onClick={saveDoor}>Save download address</button>
        </details>
        {doorError && <p role="alert" className="text-red-700">{doorError}</p>}
      </section>
      {!showChecklist && <section className="space-y-2"><h2 className="text-xl font-semibold">Address check</h2>
        <p>{{ never: 'Check the address before publishing', pending: 'Checking address', passed: 'Address reachable', failed: 'Address needs attention' }[gateway.door_check.state]} · Last checked {dateLabel(gateway.door_check.checked_at)}</p>
        {doorFailure(gateway.door_check.failure_code) && <p role="alert">{doorFailure(gateway.door_check.failure_code)}</p>}
        <button type="button" onClick={checkDoor} className="rounded border px-3 py-2">Check download address</button>
      </section>}
      <section id="gateway-identity" className="space-y-2"><h2 className="text-xl font-semibold">Identity notice</h2>
        <p>After purchase, buyers see your download address and its certificate. Your gateway sees the buyer’s network address. Ask your IT team to use a neutral download address and a certificate that names only that address.</p>
        {gateway.door_check.certificate_flags.includes('organization_in_subject') && <p role="status">Certificate warning: the subject names an organization. This does not block publishing.</p>}
        {gateway.door_check.certificate_flags.includes('extra_subject_alt_names') && <p role="status">Certificate warning: the certificate names hosts besides this address. This does not block publishing.</p>}
        {gateway.door_check.certificate_flags.filter(flag => !['organization_in_subject', 'extra_subject_alt_names'].includes(flag)).map(flag => <p role="status" key={flag}>Certificate warning: review the download address certificate.</p>)}
        {gateway.identity_ack_at && !(showChecklist && identityActionRequired) ? <p>Acknowledged: {dateLabel(gateway.identity_ack_at)}</p> : <><label className="block"><input type="checkbox" checked={ackChecked} onChange={event => setAckChecked(event.target.checked)} /> I have read the identity notice.</label><button type="button" disabled={!ackChecked} className="rounded border px-3 py-2 disabled:opacity-50" onClick={acknowledge}>Acknowledge notice</button></>}
      </section>
      <section className="space-y-2"><h2 className="text-xl font-semibold">Revoke gateway</h2>
        <button type="button" className="rounded border border-red-700 px-3 py-2 text-red-700" onClick={() => setConfirmRevoke(true)}>Revoke gateway</button>
        {confirmRevoke && <div role="dialog" aria-label="Confirm revocation" className="rounded border p-4"><p>{GATEWAY_REMOVAL_EFFECT}</p>{openOrders !== null && <p role="alert">{openOrders} open orders have undelivered files. Confirm only if you want to remove the gateway now.</p>}<button type="button" className="rounded bg-red-700 px-3 py-2 text-white" onClick={() => revoke(openOrders !== null)}>Confirm revoke</button><button type="button" className="ml-2 rounded border px-3 py-2" onClick={() => { setConfirmRevoke(false); setOpenOrders(null); }}>Cancel</button></div>}
      </section>
    </>}
    <section id="gateway-files" className="space-y-3"><h2 className="text-xl font-semibold">Files</h2>
      {fileError && <p role="alert" className="text-red-700">{fileError}</p>}
      {!files.length && <p>No files have appeared yet. Ask your IT team to check the gateway’s file folder, then <button type="button" className="underline" onClick={() => setReload(value => value + 1)}>reload the files</button>.</p>}
      <ul className="space-y-2">{files.map(file => <li key={file.file_id} className="space-y-2 rounded border p-3">
        <h3 className="font-medium">{file.display_name}</h3>
        <p>{fileTypeLabel(file.media_type)} · {fileSizeLabel(file.size_bytes)} · Updated {dateLabel(file.changed_at)}</p>
        <p>{fileStatusLabel(file)}</p>
        {file.present && file.description.state !== 'described' && file.description.state !== 'requested' && gateway.status !== 'revoked' &&
          <button type="button" onClick={() => setConfirmFile(file)} className="text-indigo-700 underline">{file.description.state === 'stale' ? 'Describe again' : 'Describe'}</button>}
        {gateway.status !== 'revoked' && <label className="ml-2 inline-flex gap-1"><input type="checkbox" aria-label={`Select ${file.display_name}`} checked={selectedFileIds.includes(file.file_id)} disabled={!file.offerable || creatingListing || !!draftListingId} onChange={event => {
          const fileIds = event.target.checked ? [...selectedFileIds, file.file_id] : selectedFileIds.filter(fileId => fileId !== file.file_id);
          keepEditedTermsInput({ fileIds }); setSelectedFileIds(fileIds);
        }} /> Select</label>}
        {file.description.state === 'described' && <details>
          <summary>Show file details</summary>
          {isTableMember(file) && <><p>Rows: {file.description.row_count.toLocaleString()}</p>
            <ul className="space-y-2">{file.description.columns.map((column, index) => <li key={`${column.name}-${index}`}>
              <strong>{column.name}</strong> · {column.type} · Empty values {column.null_rate_pct === null ? 'unknown' : `${column.null_rate_pct}%`} · Distinct values {column.distinct_bucket}
            </li>)}</ul>
          </>}
          <p>SHA-256 fingerprint <code>{file.description.sha256}</code></p>
        </details>}
      </li>)}</ul>
      {fileCursor && <button type="button" className="rounded border px-3 py-2" onClick={async () => { const requestId = id; try { const page = await listGatewayFiles(requestId, fileCursor); if (!isCurrent(requestId)) return; setFiles(current => [...current, ...page.files]); setFileCursor(page.next_cursor); } catch { if (isCurrent(requestId)) setFileError('We could not load more files. Try again.'); } }}>Load more files</button>}
      {gateway.status !== 'revoked' && selectedFileIds.length > 0 && !showListingForm && <button type="button" className="rounded border px-3 py-2" onClick={() => setShowListingForm(true)}>Create listing</button>}
      {gateway.status !== 'revoked' && showListingForm && <form onSubmit={createListing} className="space-y-3 rounded border p-4">
        <h3 className="font-semibold">Create listing</h3>
        <label className="block">Title <input className="block w-full rounded border p-2" required minLength={3} maxLength={255} disabled={!!draftListingId} value={listingTitle} onChange={event => { keepEditedTermsInput({ title: event.target.value }); setListingTitle(event.target.value); }} /></label>
        <label className="block">Description <textarea className="block w-full rounded border p-2" required minLength={10} disabled={!!draftListingId} value={listingDescription} onChange={event => { keepEditedTermsInput({ description: event.target.value }); setListingDescription(event.target.value); }} /></label>
        <label className="block">Price {floorEnabled && "(USD)"} <input className="block w-full rounded border p-2" type="text" inputMode="decimal" required disabled={!!draftListingId} value={listingPrice} aria-invalid={listingError?.price || undefined} aria-describedby={listingError?.price ? 'gateway-listing-error' : undefined} onChange={event => {
          keepEditedTermsInput({ price: event.target.value });
          setListingPrice(event.target.value);
          if (listingError?.price) setListingError(null);
        }} /></label>
        <p>{floorEnabled
          ? admissibleDraftPrice
            ? (belowPublicListingFloor(listingPrice) ? priceCopy.draft : priceCopy.changes)
            : priceCopy.gatewayDraftPrice
          : 'Enter $0 for a free listing, or set a price of at least $25.'}</p>
        {filesNotRestored && <p role="status" className="text-amber-900">{SELLER_TERMS_COPY.draftFilesNotRestored}</p>}
        {listingError && (listingError.terms
          ? <SellerTermsRefusalNotice refusal={listingError.terms} message={listingError.message} returnPath={`/dashboard/gateways/${encodeURIComponent(id)}`}
            onRetry={() => void submitListing()} retryDisabled={creatingListing} className="text-red-700" />
          : <p id="gateway-listing-error" role="alert" className="text-red-700">{listingError.message}</p>)}
        {draftListingId && <p>Draft created. <Link href={`/dashboard/listings/${encodeURIComponent(draftListingId)}/edit`} className="text-indigo-700 underline">Open draft</Link> to change its details or source.</p>}
        <button type="submit" disabled={creatingListing} className="rounded bg-indigo-700 px-3 py-2 text-white disabled:opacity-50">{creatingListing ? 'Creating…' : 'Create draft'}</button>
      </form>}
      {confirmFile && <div role="dialog" aria-label="Confirm description" className="space-y-3 rounded border p-4"><p>Preview the file on the machine that runs your gateway before sharing its description. Check the first line of text files. Values on that line may be shared as column names.</p>
        <p>ai.market receives file size and a fingerprint for other files, and column names, types and counts for tables.</p>
        <details><summary>Technical details for your IT team</summary><p>{DESCRIPTION_CONFIRMATION}</p><p>Run this command on the machine that hosts your files to preview your selection.</p>
          <pre className="max-w-full whitespace-pre-wrap [overflow-wrap:anywhere]"><code>aim-gateway preview {confirmFile.file_id}</code></pre>
        </details><button type="button" className="rounded bg-indigo-700 px-3 py-2 text-white" onClick={describe}>Confirm describe</button><button type="button" className="ml-2 rounded border px-3 py-2" onClick={() => setConfirmFile(null)}>Cancel</button></div>}
    </section>
    <details className="min-w-0 space-y-3"><summary className="font-semibold">Show support log</summary>
      <p>Use this log with your IT team to see what the gateway sent to ai.market.</p>
      <label>Message type <select value={messageType} onChange={event => { const type = event.target.value as GatewayMessageType | ''; setMessageType(type); void loadMessages(undefined, type); }} className="ml-2 rounded border p-2"><option value="">All types</option>{MESSAGE_TYPES.map(type => <option key={type} value={type}>{type}</option>)}</select></label>
      {messageError && <><p role="alert" className="text-red-700">{messageError}</p>
        <button type="button" className="rounded border px-3 py-2" onClick={() => void loadMessages(undefined, messageType)}>Reload support log</button></>}
      <ol className="space-y-3">{sortedMessages.map((message, index) => <li key={message.seq}>{index > 0 && message.seq > sortedMessages[index - 1].seq + 1 && <p className="rounded bg-amber-50 p-2">Messages {sortedMessages[index - 1].seq + 1} to {message.seq - 1} {messageType ? 'not shown by this filter or missing' : 'missing'}</p>}<article className="rounded border bg-white p-3"><p>Message {message.seq} · {message.message_type} · {dateLabel(message.received_at)}</p><pre className="max-w-full whitespace-pre-wrap text-xs [overflow-wrap:anywhere]">{JSON.stringify(message.body, null, 2)}</pre></article></li>)}</ol>
      {messageCursor && <button type="button" className="rounded border px-3 py-2" disabled={messagesPending} onClick={() => void loadMessages(messageCursor, messageType)}>Load more messages</button>}
    </details>
  </div>;
}
