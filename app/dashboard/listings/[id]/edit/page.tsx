'use client';

import {ESTATE_PRESENTATION} from '@/api/listingAuthority';
import {readListingDraft, stageEstateTerms, type SavedListingDraft} from '@/api/sellerListingDraft';
import {getGatewayListingSource, publishEstateGateway} from '@/api/sellerGateways';
import {estateMessage} from '@/lib/vectoraizHandoff';
import {EstateEditLink, EstateMandateReview} from '@/components/seller-workspace/EstateAuthorityReview';
import PurchaserReview from '@/components/gateways/PurchaserReview';
import { customerLoadError } from '@/lib/customerMessages';
import ListingDocumentsEditor from '@/components/listing/ListingDocumentsEditor';

import MarkdownTextField,{descriptionTooLong} from '@/components/listing/MarkdownTextField';

import { useState, useEffect, useCallback } from 'react';
import { useRouter, useParams } from 'next/navigation';
import { isAxiosError } from 'axios';
import { getListingAccessWindow, getListing, updateListing, unpublishListing, publishListing } from '@/api/listings';
import { notifyCapabilitiesChanged } from '@/components/onboarding/SellerSetupProgressBar';
import { useToast } from '@/components/Toast';
import { belowListingStorageMinimum, belowPublicListingFloor, listingPriceCents, publicListingFloorEnabled, publicListingPriceCopy, publicPriceRefusal } from '@/lib/public-listing-price';
import { useAllAILocale } from '@/components/allai/AllAIContext';
import { formatListingActionError } from '@/lib/listing-action-error';
import SellerAtAGlance from '@/components/listings/SellerAtAGlance';
import SellerShareControls from '@/components/listings/SellerShareControls';
import SellerLicenseSelection from '@/components/seller-workspace/SellerLicenseSelection';
import {createStandardSelection,isCompleteLicenseSelection,type LicenseSelection} from '@/api/listingLicenses';
import {authorityAvailable,estateAvailable,getAuthorityCapabilities,readAuthorityReview,setEstateWorkspaceVisibility,type AuthorityReview,type EstateReconfirmationReceipt,getSellerWorkspaceCapabilities} from '@/api/sellerWorkspace';
import {getSellerLegalIdentity,refreshSellerLegalIdentity,legalIdentityFailure,LEGAL_IDENTITY_SUPPORT_PATH} from '@/api/sellerLegalIdentity';
import { gatewayErrorCode } from '@/api/gatewayDelivery';
import { blockerMessage } from '@/components/gateways/presentation';
import ListingGatewaySource from '@/components/gateways/ListingGatewaySource';
import type { GatewayBlocker, GatewayFile, SellerGateway } from '@/types/sellerGateway';
import Link from 'next/link';
import {sessionLifecycle} from '@/api/connector-seller-settings';
import {useAuthStore} from '@/store/auth';

const CATEGORIES = ['Finance', 'Healthcare', 'Technology', 'Real Estate', 'Government', 'Marketing'];
const FORMATS = ['csv', 'tsv', 'jsonl', 'parquet', 'json', 'xlsx', 'other'];
const COMPLIANCE_FRAMEWORKS = ['GDPR', 'HIPAA', 'CCPA', 'SOC2', 'ISO27001'];

interface EditData {
  title: string;
  description: string;
  category: string;
  tags: string[];
  price: string;
  pricing_type: 'one_time' | 'subscription' | 'both';
  data_format: string;
  source_row_count: number;
  compliance_frameworks: string[];
  compliance_notes: string;
  status: string;
}

export default function EditListingPage() {
  const router = useRouter();
  const params = useParams();
  const id = params.id as string;
  const { toast } = useToast();
  const floorEnabled = publicListingFloorEnabled();
  const locale = useAllAILocale();
  const priceCopy = publicListingPriceCopy[locale];
  const [savedPricing, setSavedPricing] = useState<Pick<EditData, 'price' | 'pricing_type'> & {
    storedPrice: number | string | undefined;
  }>();
  const [priceError, setPriceError] = useState<string | null>(null);

  const account=useAuthStore(state=>state.user?.id);
  const [authorityReference,setAuthorityReference]=useState<{id:string;account:string|undefined;version:string|null}|null>(null);
  const [estate,setEstate]=useState<{account:string;id:string;review:AuthorityReview;draft:SavedListingDraft|null}|null>(null);
  const estateListing = estate?.id === id && estate.account === account ? estate : null;
  const [termsError,setTermsError]=useState('');
  const [termsKey,setTermsKey]=useState<{version:string;key:string}|null>(null);
  const [visibilityKey,setVisibilityKey]=useState<{version:string;resume:boolean;key:string}|null>(null);
  const [estateRoute,setEstateRoute]=useState<'gateway'|'bucket'|null>(null);
  const [estateVisibilityError,setEstateVisibilityError]=useState('');
  const authorityVersion=authorityReference?.id===id&&authorityReference.account===account?authorityReference.version:null;
  const publishedVersion = estateListing?.review.published?.listing_version_id;
  useEffect(()=>{
    let active=true;const same=sessionLifecycle();setAuthorityReference(null);setEstate(null);setTermsError('');setTermsKey(null);setVisibilityKey(null);setEstateRoute(null);setEstateVisibilityError('');
    void (async()=>{
      try{
        if (!account) return;
        const capabilities = await getAuthorityCapabilities();
        if (!authorityAvailable(capabilities)) return;
        if(!active||!same())return;
        const owner=await getListingAccessWindow(id);
        if (!active || !same()) return;
        const version = owner.authority_version_id ?? null;
        setAuthorityReference({id,account,version});
        if (!version || !estateAvailable(capabilities)) return;
        const review = await readAuthorityReview(version);
        if (!active || !same() || (!review.published?.estate && review.public_review?.presentation_version !== ESTATE_PRESENTATION)) return;
        setEstate({account,id,review,draft:null});
        const draft = await readListingDraft();
        if (active && same() && draft?.listing_id === id && draft.authority_version_id &&
            (!review.published || draft.base_listing_version_id === review.published.listing_version_id))
          setEstate(current => current?.review === review && !current.draft ? {...current, draft} : current);

      }catch{/* Owner recovery stays dark when unavailable. */}
    })();
    return()=>{active=false;};
  },[id,account]);
  useEffect(() => {
    if (!publishedVersion) return;
    let active = true;
    const same = sessionLifecycle();
    void getGatewayListingSource(id).then(source => {
      if (active && same()) setEstateRoute(source?.type === 'gateway' ? 'gateway' : source === null ? 'bucket' : null);
    }).catch(() => undefined);
    return () => {active = false;};
  }, [id, account, publishedVersion]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [summaryRevision, setSummaryRevision] = useState(0);
  const [listingSlug, setListingSlug] = useState<string | undefined>();
  const [hasStoredFormat, setHasStoredFormat] = useState(false);
  const [data, setData] = useState<EditData>({
    title: '',
    description: '',
    category: 'Technology',
    tags: [],
    price: '10',
    pricing_type: 'one_time',
    data_format: '',
    source_row_count: 0,
    compliance_frameworks: [],
    compliance_notes: '',
    status: 'draft',
  });
  const [tagInput, setTagInput] = useState('');
  const [listingLicensesEnabled, setListingLicensesEnabled] = useState(false);
  const [licenceEdit, setLicenceEdit] = useState<{account:string|undefined;id:string;selection:LicenseSelection}>();
  const licenseSelection = licenceEdit?.account===account&&licenceEdit?.id===id ? licenceEdit.selection : createStandardSelection();
  const [savedGatewaySourceListingId, setSavedGatewaySourceListingId] = useState<string | null>(null);
  const [savedGateway, setSavedGateway] = useState<SellerGateway | null>(null);
  const [sourceFiles, setSourceFiles] = useState<GatewayFile[]>([]);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<ReturnType<typeof formatListingActionError> | null>(null);
  const showActionError = (error: unknown) => {
    const failure = formatListingActionError(error);
    setActionError(failure);
    toast(failure.message, 'error');
  };
  const [publishBlockers, setPublishBlockers] = useState<GatewayBlocker[]>([]);
  const onSourceDirty = useCallback(() => setSavedGatewaySourceListingId(null), []);
  const onSourceSaved = useCallback((gateway: SellerGateway, files: GatewayFile[]) => {
    setSavedGatewaySourceListingId(id);
    setSavedGateway(gateway); setSourceFiles(files); setPublishError(null); setPublishBlockers([]);
  }, [id]);
  const cents = listingPriceCents(data.price);
  const priceChanged = savedPricing
    ? data.price !== savedPricing.price && (cents === undefined || cents !== listingPriceCents(savedPricing.price))
    : data.price !== '10';
  const labelChanged = !!savedPricing && data.pricing_type !== savedPricing.pricing_type;
  const pricingChanged = priceChanged || labelChanged;
  const belowStorageMinimum = belowListingStorageMinimum(cents);
  const showStorageMinimum = floorEnabled && priceChanged && belowStorageMinimum && priceError !== priceCopy.storageMinimum;
  const showCommercialPriceGuidance = belowPublicListingFloor(data.price) &&
    (data.status === 'draft' ? priceChanged && !belowStorageMinimum : pricingChanged);
  const pricingTypes: EditData['pricing_type'][] = ['one_time', 'subscription'];
  if (floorEnabled && savedPricing?.pricing_type === 'both') pricingTypes.push('both');
  const canPublish = data.status === 'unlisted' || (data.status === 'draft' && savedGatewaySourceListingId === id);

  const savePriceBeforePublish = floorEnabled && canPublish && pricingChanged;
  const publishPriceReason = savePriceBeforePublish ? priceCopy.saveFirst
    : canPublish && belowPublicListingFloor(savedPricing?.price ?? '') ? priceCopy.savedPrice : undefined;

  const fetchListing = useCallback(async () => {
    const sameSession = sessionLifecycle();
    try {
      const [res, capabilities] = await Promise.all([getListing(id), getSellerWorkspaceCapabilities().catch(() => null)]);
      if (!sameSession()) return;
      const l = res as any;
      const licensesEnabled = capabilities?.listing_licenses === true;
      setListingLicensesEnabled(licensesEnabled);
      if (licensesEnabled && l.license_selection) setLicenceEdit({account,id,selection:l.license_selection});
      setListingSlug(typeof l.slug === 'string' ? l.slug : undefined);
      setHasStoredFormat(Boolean(l.data_format));
      const storedPrice = l.pricing?.price ?? l.price ?? (floorEnabled ? undefined : 10);
      const pricingType = l.pricing?.pricing_type ?? l.pricing_type ?? 'one_time';
      const price = String(storedPrice ?? '');
      setSavedPricing({price, pricing_type: pricingType, storedPrice});
      setData({
        title: l.title || '',
        description: l.description || '',
        category: l.category || 'Technology',
        tags: l.tags || [],
        price,
        pricing_type: pricingType,
        data_format: l.data_format ?? '',
        source_row_count: l.source_row_count ?? l.row_count ?? 0,
        compliance_frameworks: l.compliance_frameworks || [],
        compliance_notes: l.compliance_notes || '',
        status: l.status || 'draft',
      });
    } catch {
      toast(customerLoadError("listing"), 'error');
      router.push('/dashboard/listings');
    } finally {
      setLoading(false);
    }
  }, [id, account, router, toast, floorEnabled]);

  useEffect(() => {
    fetchListing();
  }, [fetchListing]);

  const update = (fields: Partial<EditData>) => setData((prev) => ({ ...prev, ...fields }));

  const addTag = () => {
    const tag = tagInput.trim();
    if (tag && !data.tags.includes(tag)) {
      update({ tags: [...data.tags, tag] });
    }
    setTagInput('');
  };

  const removeTag = (idx: number) => {
    update({ tags: data.tags.filter((_, i) => i !== idx) });
  };

  const toggleFramework = (fw: string) => {
    if (data.compliance_frameworks.includes(fw)) {
      update({ compliance_frameworks: data.compliance_frameworks.filter((f) => f !== fw) });
    } else {
      update({ compliance_frameworks: [...data.compliance_frameworks, fw] });
    }
  };

  const handleSave = async () => {
    if (descriptionTooLong(data.description)) return;
    setPriceError(null);
    if (cents === undefined && data.price !== savedPricing?.price) {
      setPriceError(floorEnabled ? priceCopy.amountFormat : priceCopy.legacyAmountFormat);
      return;
    }
    const price = cents === undefined ? savedPricing?.storedPrice : cents / 100;
    setActionError(null);
    setSaving(true);
    const submittedFormat = data.data_format;
    try {
      await updateListing(id, {
        title: data.title,
        description: data.description,
        category: data.category,
        tags: data.tags,
        ...(!floorEnabled || priceChanged ? {price} : {}),
        ...(!floorEnabled || labelChanged ? {pricing_type: data.pricing_type} : {}),
        // Empty formats must be omitted: the backend cannot clear a stored format consistently.
        ...(submittedFormat ? { data_format: submittedFormat } : {}),
        source_row_count: data.source_row_count,
        compliance_frameworks: data.compliance_frameworks,
        compliance_notes: data.compliance_notes,
      });
      if (floorEnabled && pricingChanged) {
        setSavedPricing({price: data.price, pricing_type: data.pricing_type, storedPrice: price});
        setPublishError(null);
      }
      setHasStoredFormat(previous => submittedFormat ? true : previous);
      setSummaryRevision(value => value + 1);
      toast('Listing saved', 'success');
    } catch (err: unknown) {
      const refusal = publicPriceRefusal(err, priceCopy);
      if (refusal) setPriceError(refusal);
      else showActionError(err);
    } finally {
      setSaving(false);
    }
  };

  const handleUnpublish = async () => {
    setActionError(null);
    setSaving(true);
    try {
      await unpublishListing(id);
      toast('Listing unpublished', 'success');
      setData((prev) => ({ ...prev, status: 'unlisted' }));
    } catch (err: unknown) {
      showActionError(err);
    } finally {
      setSaving(false);
    }
  };

  // A sole-trader seller's licence acceptance is bound to their saved legal identity version; without it the backend
  // refuses publication with 409 SELLER_LEGAL_IDENTITY_REQUIRED. Organization sellers resolve identity server-side and
  // ignore the version, so a missing personal identity must not block them here: send the version only when known.
  const withLegalIdentityVersion = async (selection: LicenseSelection): Promise<LicenseSelection> => {
    const rest: LicenseSelection = { ...selection };
    delete rest.identity_version;
    try { await refreshSellerLegalIdentity(); } catch { /* a saved identity stays usable during a Stripe outage */ }
    try {
      const identity = await getSellerLegalIdentity();
      if (identity.status === 'known') return { ...rest, identity_version: identity.version };
    } catch { /* the publish response reports any identity refusal */ }
    return rest;
  };

  const handlePublish = async () => {
    if (savePriceBeforePublish) return;
    setActionError(null);
    setSaving(true);
    setPublishError(null); setPublishBlockers([]);
    try {
      if (listingLicensesEnabled) await publishListing(id, await withLegalIdentityVersion(licenseSelection));
      else await publishListing(id);
      toast('Listing published', 'success');
      notifyCapabilitiesChanged();
      setData((prev) => ({ ...prev, status: 'published' }));
    } catch (err: any) {
      const code = gatewayErrorCode(err);
      const identityFailure = listingLicensesEnabled ? legalIdentityFailure(err) : 'other';
      const priceRefusal = publicPriceRefusal(err, priceCopy);
      if (priceRefusal) setPublishError(priceRefusal);
      else if (identityFailure === 'required') setPublishError('Save your legal name and country before publishing a licensed listing. You can add them in the licence step of Seller Workspace.');
      else if (identityFailure === 'conflict') setPublishError(`Your legal details need a quick check by our support team before you can publish. Contact support: ${LEGAL_IDENTITY_SUPPORT_PATH}`);
      else if (code === 'gateway_not_publishable') {
        const blockers = err.response?.data?.error?.details?.blockers;
        setPublishError('This gateway listing cannot be published yet. Resolve these issues and try again.');
        setPublishBlockers(Array.isArray(blockers) ? blockers : []);
      } else if (code === 'gateway_offline') setPublishError('The gateway is offline. Reconnect it before publishing.');
      else if (code === 'listing_not_draft') setPublishError('Only a draft listing can be published. Refresh this listing.');
      else showActionError(err);
    } finally {
      setSaving(false);
    }
  };

  async function changeEstateVisibility() {
    const review = estateListing?.review;
    const committed = review?.published;
    const resume = data.status === 'unlisted';
    if (!review || !committed || !estateRoute || saving ||
        resume && (committed.state !== 'current' || committed.estate?.expired || committed.stop_sequence > 0) ||
        !resume && data.status !== 'published') return;
    const same = sessionLifecycle();
    const version = committed.listing_version_id;
    const key = visibilityKey?.version === version && visibilityKey.resume === resume ? visibilityKey.key : crypto.randomUUID();
    setVisibilityKey({version,resume,key});
    setEstateVisibilityError('');
    setSaving(true);
    try {
      if (estateRoute === 'bucket') await setEstateWorkspaceVisibility(id, version, resume, key);
      else if (resume) await publishEstateGateway(id, review.authority_version_id, review.binding_hash, key);
      else await unpublishListing(id, { expected_version: version });
      if (same()) {
        setData(previous => ({...previous,status:resume ? 'published' : 'unlisted'}));
        setVisibilityKey(null);
      }
    } catch (failure) {
      if (same()) {
        const stalePause = estateRoute === 'gateway' && !resume && isAxiosError(failure) && failure.response?.status === 409;
        setEstateVisibilityError(estateMessage(stalePause ? new Error('AUTHORITY_REVIEW_STALE') : failure));
      }
    }
    finally {if (same()) setSaving(false);}
  }

  async function editEstateTerms() {
    if (!estateListing?.review.published || saving) return;
    const same = sessionLifecycle();
    const version = estateListing.review.published.listing_version_id;
    const key = termsKey?.version === version ? termsKey.key : crypto.randomUUID();
    setTermsKey({version,key});
    setSaving(true);
    setTermsError('');
    try {
      const draft = await stageEstateTerms(id, version, data.description, key);
      if (same() && draft.listing_id === id && draft.base_listing_version_id === version)
        setEstate({...estateListing,draft});
    } catch (failure) {if (same()) setTermsError(estateMessage(failure));}
    finally {if (same()) setSaving(false);}
  }

  async function loadReconfirmedDraft(receipt: EstateReconfirmationReceipt) {
    if (!estateListing || receipt.listing_id !== id) throw new Error('AUTHORITY_REVIEW_STALE');
    const same = sessionLifecycle();
    const draft = await readListingDraft();
    if (!same()) return;
    if (!draft || draft.draft_id !== receipt.draft_id || draft.listing_id !== id ||
        draft.authority_version_id !== receipt.authority_version_id ||
        draft.base_listing_version_id !== publishedVersion) throw new Error('AUTHORITY_REVIEW_STALE');
    setEstate(current => current?.review === estateListing.review ? {...current, draft} : current);
  }

  if (loading) {
    return (
      <div className="flex justify-center py-12">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-[#3F51B5] border-t-transparent"></div>
      </div>
    );
  }

  if (estateListing) {
    const published = estateListing.review.published;
    const draft = estateListing.draft;
    const version = draft?.authority_version_id ?? estateListing.review.authority_version_id;
    const canChangeVisibility = !!estateRoute && !!published && (data.status === 'published' ||
      data.status === 'unlisted' && published.state === 'current' && published.stop_sequence === 0 && !published.estate?.expired);
    const canEditTerms = !draft && published?.state === 'current' && published.stop_sequence === 0 && !published.estate?.expired;
    return <main className="mx-auto max-w-3xl space-y-4">
      <Link href="/dashboard/listings" className="underline">Your listings</Link>
      <h1 className="text-2xl font-bold">{data.title}</h1>
      <EstateEditLink />
      {canEditTerms && <button type="button" className="underline" disabled={saving} onClick={() => void editEstateTerms()}>
        {termsError ? 'Try opening terms again' : 'Edit listing terms'}
      </button>}
      {termsError && <p role="alert">{termsError}</p>}
      {canChangeVisibility && <button type="button" className="underline" disabled={saving} onClick={() => void changeEstateVisibility()}>
        {data.status === 'unlisted' ? 'Resume sales' : 'Pause sales'}
      </button>}
      {estateVisibilityError && <p role="alert">{estateVisibilityError}{' '}
        <a className="underline" href={`/dashboard/listings/${encodeURIComponent(id)}/edit`}>Refresh review</a>
      </p>}
      {published && <EstateMandateReview key={estateListing.review.authority_version_id} review={estateListing.review}
        onReconfirmed={loadReconfirmedDraft}/>}
      {(!published || draft) && <PurchaserReview key={version} versionId={version} draft={draft} listingId={id}
        onPublished={review => {
          if (review.published?.state === 'historical') return;
          setEstate({...estateListing, review, draft: null});
          void fetchListing();
        }}/>}
    </main>;
  }

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      {(actionError?.setupHref || actionError?.workspaceHref) && (
        <p role="status" className="text-sm text-gray-700">
          <Link href={actionError.setupHref ?? actionError.workspaceHref!} className="font-semibold text-indigo-700 underline">
            {actionError.setupHref ? 'Finish seller setup' : 'Manage this listing in Seller Workspace.'}
          </Link>
        </p>
      )}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Edit Listing</h1>
          <p className="mt-1 text-sm text-gray-500">Update your listing details.</p>
        </div>
        <button
          onClick={() => router.push('/dashboard/listings')}
          className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
        >
          Back to Listings
        </button>
      </div>

      {data.status === 'published' && (
        <SellerShareControls listingId={id} />
      )}

      <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-6 space-y-6">
        {/* Title & Description */}
        <div className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Title</label>
            <input
              type="text"
              value={data.title}
              onChange={(e) => update({ title: e.target.value })}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#3F51B5]"
            />
          </div>

          <div>
            <label htmlFor="listing-description" className="block text-sm font-medium text-gray-700 mb-1">Description</label>
            <MarkdownTextField id="listing-description" rows={4} value={data.description} onChange={description=>update({description})}/>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Category</label>
            <select
              value={data.category}
              onChange={(e) => update({ category: e.target.value })}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#3F51B5] bg-white"
            >
              {CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>{cat}</option>
              ))}
            </select>
          </div>

          {/* Tags */}
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Tags</label>
            <div className="flex gap-2 mb-2">
              <input
                type="text"
                value={tagInput}
                onChange={(e) => setTagInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                  if (e.key === 'Enter') { e.preventDefault(); addTag(); }
                }}
                className="flex-1 rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#3F51B5]"
                placeholder="Add a tag"
              />
              <button onClick={addTag} className="rounded-lg border border-gray-300 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50">
                Add
              </button>
            </div>
            {data.tags.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {data.tags.map((tag, idx) => (
                  <span key={idx} className="inline-flex items-center gap-1 rounded-full bg-[#E8EAF6] px-3 py-1 text-xs font-medium text-[#3F51B5]">
                    {tag}
                    <button type="button" onClick={() => removeTag(idx)} className="text-blue-500 hover:text-[#3F51B5]">&times;</button>
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Data Info */}
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Format</label>
            <select
              value={data.data_format}
              disabled={saving}
              onChange={(e) => update({ data_format: e.target.value })}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#3F51B5] bg-white"
            >
              {!hasStoredFormat && <option value="">No common table format</option>}
              {FORMATS.map((fmt) => (
                <option key={fmt} value={fmt}>{fmt.toUpperCase()}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Row Count</label>
            <input
              type="number"
              min={0}
              value={data.source_row_count}
              onChange={(e) => update({ source_row_count: Number(e.target.value) })}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#3F51B5]"
            />
          </div>
        </div>

        {/* Pricing */}
        <div className="space-y-4 border-t border-gray-100 pt-4">
          <h3 className="text-sm font-semibold text-gray-900">Pricing</h3>
          <div className="flex gap-4">
            {pricingTypes.map((type) => (
              <label key={type} className="flex items-center gap-2 cursor-pointer">
                <input
                  type="radio"
                  name="pricing_type"
                  value={type}
                  checked={data.pricing_type === type}
                  onChange={() => {setPriceError(null); update({ pricing_type: type });}}
                  className="h-4 w-4 text-[#3F51B5] border-gray-300 focus:ring-[#3F51B5]"
                />
                <span className="text-sm text-gray-700">
                  {type === 'one_time' ? 'One-time purchase' : type === 'subscription' ? 'Subscription' : priceCopy.mixed}
                </span>
              </label>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="listing-price" className="block text-sm font-medium text-gray-700 mb-1">Price (USD)</label>
              <div className="relative">
                <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3">
                  <span className="text-gray-500 text-sm">$</span>
                </div>
                <input
                  id="listing-price"
                  type="text"
                  inputMode="decimal"
                  aria-describedby={priceError ? 'listing-price-error' : showStorageMinimum ? 'listing-storage-minimum' : undefined}
                  aria-invalid={!!priceError}
                  value={data.price}
                  onChange={(e) => {
                    setPriceError(null);
                    update({ price: e.target.value });
                  }}
                  className="w-full rounded-lg border border-gray-300 pl-7 pr-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#3F51B5]"
                />
              </div>
            </div>
            <div>
              <label htmlFor="listing-currency" className="block text-sm font-medium text-gray-700 mb-1">Currency</label>
              <input
                id="listing-currency"
                type="text"
                value="USD"
                readOnly
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm bg-gray-50"
              />
            </div>
          </div>
          {showStorageMinimum && <p id="listing-storage-minimum" className="text-sm text-amber-900">{priceCopy.storageMinimum}</p>}
          {showCommercialPriceGuidance &&
            <p className="text-sm text-amber-900">{data.status === 'published' ? priceCopy.liveEdit : data.status === 'unlisted' ? priceCopy.resume : priceCopy.draft}</p>}
          {priceError && <p id="listing-price-error" role="alert" className="text-sm text-red-800">{priceError}</p>}
        </div>

        {/* Compliance */}
        <div className="space-y-3 border-t border-gray-100 pt-4">
          <h3 className="text-sm font-semibold text-gray-900">Compliance</h3>
          {COMPLIANCE_FRAMEWORKS.map((fw) => {
            const active = data.compliance_frameworks.includes(fw);
            return (
              <label
                key={fw}
                className={`flex items-center justify-between p-3 rounded-lg border cursor-pointer transition-colors ${
                  active ? 'border-[#C5CAE9] bg-[#E8EAF6]' : 'border-gray-200 bg-white hover:bg-gray-50'
                }`}
              >
                <div className="flex items-center gap-3">
                  <input
                    type="checkbox"
                    checked={active}
                    onChange={() => toggleFramework(fw)}
                    className="h-4 w-4 rounded border-gray-300 text-[#3F51B5] focus:ring-[#3F51B5]"
                  />
                  <span className="text-sm font-medium text-gray-900">{fw}</span>
                </div>
                {active && (
                  <span className="inline-flex rounded-full bg-green-100 px-2.5 py-0.5 text-xs font-medium text-green-800">
                    Compliant
                  </span>
                )}
              </label>
            );
          })}
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Compliance Notes</label>
            <textarea
              rows={2}
              value={data.compliance_notes}
              onChange={(e) => update({ compliance_notes: e.target.value })}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#3F51B5]"
              placeholder="Any additional compliance information..."
            />
          </div>
        </div>
      </div>

      <ListingDocumentsEditor listingId={id}/>

      {listingLicensesEnabled && <SellerLicenseSelection key={JSON.stringify([account,id])} value={licenseSelection} onChange={selection=>setLicenceEdit({account,id,selection})} disabled={saving} />}

      {data.status === 'draft' && <ListingGatewaySource listingId={id} onSourceDirty={onSourceDirty} onSourceSaved={onSourceSaved} />}

      <SellerAtAGlance listingId={id} slug={listingSlug} active={!saving} revision={summaryRevision} />

      {/* Actions */}
      <PurchaserReview versionId={authorityVersion} />
      {publishPriceReason && <p role="status" className="text-sm text-amber-900">{publishPriceReason}</p>}
      {publishError && <div role="alert" className="rounded border border-red-300 p-3 text-red-700"><p>{publishError}</p>{publishBlockers.length > 0 && <ul className="list-disc pl-6">{publishBlockers.map((blocker, index) => <li key={`${blocker.code}-${blocker.file_id ?? index}`}>{blockerMessage(blocker, sourceFiles)}</li>)}</ul>}</div>}
      {canPublish && savedGateway && !savedGateway.identity_ack_at && <p className="rounded border border-amber-300 p-3 text-sm">Before this listing goes live: after purchase, buyers learn your door hostname and certificate. Use a neutral hostname. <Link href={`/dashboard/gateways/${encodeURIComponent(savedGateway.gateway_id)}`} className="text-indigo-700 underline">Review and acknowledge the gateway identity notice</Link>.</p>}
      <div className="flex items-center justify-between bg-white rounded-xl border border-gray-200 shadow-sm px-6 py-4">
        <div className="text-sm text-gray-500">
          Status: <span className="font-medium text-gray-900 capitalize">{data.status.replace('_', ' ')}</span>
        </div>
        <div className="flex items-center gap-3">
          {data.status === 'published' && (
            <button
              onClick={handleUnpublish}
              disabled={saving}
              className="rounded-lg border border-yellow-300 px-4 py-2 text-sm font-medium text-yellow-700 hover:bg-yellow-50 disabled:opacity-50"
            >
              Unpublish
            </button>
          )}
          {canPublish && (
            <button
              onClick={handlePublish}
              disabled={saving || savePriceBeforePublish || (listingLicensesEnabled && !isCompleteLicenseSelection(licenseSelection))}
              className="rounded-lg border border-yellow-300 px-4 py-2 text-sm font-medium text-yellow-700 hover:bg-yellow-50 disabled:opacity-50"
            >
              Publish
            </button>
          )}
          <button
            onClick={handleSave}
            disabled={saving || descriptionTooLong(data.description)}
            className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
          >
            {saving ? 'Saving...' : floorEnabled && data.status !== 'draft' ? priceCopy.saveChanges : 'Save Draft'}
          </button>
        </div>
      </div>
    </div>
  );
}
