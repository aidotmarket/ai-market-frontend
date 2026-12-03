'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { gatewayErrorCode } from '@/api/gatewayDelivery';
import { getGatewayListingSource, listGatewayFiles, listSellerGateways, saveGatewayListingSource } from '@/api/sellerGateways';
import { useGatewayOnboardingExposure, useGatewayVisit } from '@/lib/gateway-access';
import { blockerMessage, fileSizeLabel, fileStatusLabel, fileTypeLabel, gatewayListSummary } from './presentation';
import OnboardingChecklist from './OnboardingChecklist';
import type { GatewayFile, SellerGateway } from '@/types/sellerGateway';

const saveErrors: Record<string, string> = {
  invalid_gateway_source: 'Choose a gateway and 1 to 200 different files.',
  gateway_not_found: 'This gateway is no longer available. Choose another gateway.',
  listing_not_found: 'This listing is no longer available. Return to your listings.',
  file_not_found: 'A selected file is no longer available. Refresh the gateway files.',
  listing_not_draft: 'Only a draft listing can change its gateway source.',
};

function fileBlocker(file: GatewayFile) {
  if (!file.present) return { code: 'file_missing', file_id: file.file_id };
  if (file.description.state === 'stale') return { code: 'file_stale', file_id: file.file_id };
  return { code: 'file_not_described', file_id: file.file_id };
}

type Props = {
  listingId: string;
  onSourceSaved: (gateway: SellerGateway, files: GatewayFile[]) => void;
  onSourceDirty: () => void;
};

export default function ListingGatewaySource(props: Props) {
  const visit = useGatewayVisit();
  return <ListingGatewayFiles key={`${visit}:${props.listingId}`} {...props} />;
}

function ListingGatewayFiles({ listingId, onSourceSaved, onSourceDirty }: Props) {
  const [gateways, setGateways] = useState<SellerGateway[] | null>(null);
  const [gatewayId, setGatewayId] = useState('');
  const [files, setFiles] = useState<GatewayFile[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [saving, setSaving] = useState(false);
  const [readState, setReadState] = useState<'loading' | 'ready' | 'failed' | 'disabled'>('loading');
  const [readAgain, setReadAgain] = useState(0);
  const [fileRead, setFileRead] = useState(0);
  const [filesFailed, setFilesFailed] = useState(false);
  const [unexposedGateway, setUnexposedGateway] = useState<string | null>(null);
  const activeVisit = useRef(false);
  useLayoutEffect(() => {
    activeVisit.current = true;
    return () => { activeVisit.current = false; };
  }, []);
  const gateway = gateways?.find(item => item.gateway_id === gatewayId);
  const onboardingEnabled = useGatewayOnboardingExposure(saved ? gatewayId : undefined);
  const showChecklist = onboardingEnabled && unexposedGateway !== gatewayId;
  const loseExposure = useCallback(() => setUnexposedGateway(gatewayId), [gatewayId]);

  useEffect(() => {
    let active = true;
    listSellerGateways().then(async items => {
      const source = await getGatewayListingSource(listingId);
      if (!active) return;
      if (source) {
        const restoredGateway = items.find(item => item.gateway_id === source.gateway_id);
        if (restoredGateway) {
          setGatewayId(source.gateway_id);
          setSelected(source.file_ids);
          setSaved(true);
          onSourceSaved(restoredGateway, []);
        }
      }
      setGateways(items);
      setReadState('ready');
    }).catch((cause: unknown) => {
      if (!active) return;
      const status = (cause as { response?: { status?: number } })?.response?.status;
      setReadState(status === 404 && gatewayErrorCode(cause) === 'gateway_disabled' ? 'disabled' : 'failed');
    });
    return () => { active = false; };
  }, [listingId, onSourceSaved, readAgain]);

  useEffect(() => {
    if (!gatewayId || !gateway) return;
    let active = true;
    setFiles([]); setCursor(null); setLoadingFiles(true); setFilesFailed(false); setError(null);
    listGatewayFiles(gatewayId).then(page => {
      if (!active) return;
      setFiles(page.files); setCursor(page.next_cursor);
    }).catch(() => { if (active) setFilesFailed(true); })
      .finally(() => { if (active) setLoadingFiles(false); });
    return () => { active = false; };
  }, [gatewayId, gateway, fileRead]);

  useEffect(() => {
    if (saved && gateway) onSourceSaved(gateway, files.filter(file => selected.includes(file.file_id)));
  }, [saved, gateway, files, selected, onSourceSaved]);

  if (readState === 'disabled') return null;
  if (!gateways || readState === 'failed') return <section className="space-y-2 rounded border p-4">
    <h2 className="text-lg font-semibold">Deliver from a gateway</h2>
    {readState === 'failed' ? <><p role="alert">We could not load the saved gateway source. Reload your gateways to continue.</p>
      <button type="button" className="rounded border px-3 py-2" onClick={() => { setReadState('loading'); setReadAgain(value => value + 1); }}>Reload gateways</button>
    </> : <p role="status">Loading your gateways…</p>}
  </section>;
  const selectedFiles = files.filter(file => selected.includes(file.file_id));
  const unlistedCount = selected.length - selectedFiles.length;
  const gatewayLink = `/dashboard/gateways/${encodeURIComponent(gatewayId)}`;
  function markDirty() {
    if (saved) onSourceDirty();
    setSaved(false);
  }

  async function loadMore() {
    if (!cursor) return;
    setLoadingFiles(true); setError(null);
    try {
      const page = await listGatewayFiles(gatewayId, cursor);
      if (!activeVisit.current) return;
      setFiles(current => [...current, ...page.files]); setCursor(page.next_cursor);
    } catch { setError('We could not load more files. Try again.'); }
    finally { setLoadingFiles(false); }
  }

  async function save() {
    if (!gateway || selected.length < 1 || selected.length > 200) {
      setError(saveErrors.invalid_gateway_source); return;
    }
    setSaving(true); setError(null);
    try {
      await saveGatewayListingSource(listingId, { type: 'gateway', gateway_id: gatewayId, file_ids: selected });
      if (!activeVisit.current) return;
      setSaved(true);
      onSourceSaved(gateway, selectedFiles);
    } catch (cause) {
      setError(saveErrors[gatewayErrorCode(cause) ?? ''] ?? 'We could not save the gateway source. Try again.');
    } finally { setSaving(false); }
  }

  return <section className="min-w-0 space-y-3 rounded-xl border border-gray-200 bg-white p-4 [overflow-wrap:anywhere] sm:p-6">
    <h2 className="text-lg font-semibold">Deliver from a gateway</h2>
    {gateways.length === 0 && <p>You have no gateways yet. <Link className="text-indigo-700 underline" href="/dashboard/gateways">View gateways</Link></p>}
    {gateways.length > 0 && <>
    <label className="block">Gateway
      <select aria-label="Gateway" className="mt-1 block w-full rounded border p-2" value={gatewayId} disabled={saving || loadingFiles} onChange={event => {
        setGatewayId(event.target.value); setSelected([]); markDirty(); setFiles([]); setCursor(null); setError(null);
      }}>
        <option value="">Choose a gateway</option>
        {gateways.map(item => <option key={item.gateway_id} value={item.gateway_id}>{item.name}</option>)}
      </select>
    </label>
    {gateway && <>
      <p>{gatewayListSummary(gateway)} <Link className="text-indigo-700 underline" href={gatewayLink}>Open gateway</Link></p>
      {saved && showChecklist ? <OnboardingChecklist key={gatewayId} gatewayId={gatewayId} listingId={listingId} files={files}
        onExposureLost={loseExposure} />
        : gateway.blockers.some(blocker => !blocker.file_id) && <ul className="list-disc pl-6">{gateway.blockers.filter(blocker => !blocker.file_id).map((blocker, index) => <li key={`${blocker.code}-${index}`}>{blockerMessage(blocker, files)}</li>)}</ul>}
      <div className="space-y-2">
        <h3 className="font-medium">Files</h3>
        {files.map(file => <label key={file.file_id} className="flex gap-2 rounded border p-2">
          <input type="checkbox" checked={selected.includes(file.file_id)} disabled={saving} onChange={() => {
            setSelected(current => current.includes(file.file_id) ? current.filter(id => id !== file.file_id) : [...current, file.file_id]); markDirty();
          }} />
          <span className="min-w-0"><strong>{file.display_name}</strong> · {fileSizeLabel(file.size_bytes)} · {fileTypeLabel(file.media_type)} · {fileStatusLabel(file)}
            {selected.includes(file.file_id) && !file.offerable && <span className="block text-amber-800">{blockerMessage(fileBlocker(file), files)} <Link className="underline" href={gatewayLink}>Review gateway file</Link></span>}
          </span>
        </label>)}
        {unlistedCount > 0 && <p>{unlistedCount} selected {unlistedCount === 1 ? 'file is' : 'files are'} not in the current file list.</p>}
        {cursor && <button type="button" className="rounded border px-3 py-2" disabled={loadingFiles || saving} onClick={loadMore}>Load more files</button>}
        {loadingFiles && <p>Loading files…</p>}
        {filesFailed ? <><p role="alert">We could not load the files. Reload the files to check your selection.</p>
          <button type="button" className="rounded border px-3 py-2" onClick={() => setFileRead(value => value + 1)}>Reload files</button>
        </> : !loadingFiles && !files.length && <p>No files have appeared. <Link className="underline" href={gatewayLink}>Review gateway files</Link></p>}
      </div>
      <button type="button" className="rounded border px-3 py-2" disabled={saving || selected.length === 0 || selected.length > 200} onClick={save}>Save gateway source</button>
      {saved && <p role="status">Gateway source saved.</p>}
    </>}
    </>}
    {error && <p role="alert" className="text-red-700">{error}</p>}
  </section>;
}
