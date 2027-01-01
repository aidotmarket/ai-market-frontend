'use client';

import PurchaserReview from '@/components/gateways/PurchaserReview';
import { customerLoadError } from '@/lib/customerMessages';
import ListingDocumentsEditor from '@/components/listing/ListingDocumentsEditor';

import MarkdownTextField,{descriptionTooLong} from '@/components/listing/MarkdownTextField';

import { useState, useEffect, useCallback, useRef } from 'react';
import { useRouter, useParams } from 'next/navigation';
import { getListingAccessWindow, getListing, updateListing, unpublishListing, publishListing } from '@/api/listings';
import { notifyCapabilitiesChanged } from '@/components/onboarding/SellerSetupProgressBar';
import { useToast } from '@/components/Toast';
import { belowListingStorageMinimum, belowPublicListingFloor, listingPriceCents, publicListingFloorEnabled, publicListingPriceCopy, publicPriceRefusal } from '@/lib/public-listing-price';
import { useAllAILocale } from '@/components/allai/AllAIContext';
import SellerProvenance, { publicationRefusal } from '@/components/seller/provenance/SellerProvenance';
import { copy as provenanceCopy } from '@/components/seller/provenance/copy';
import { formatListingActionError, listingTagValidationError } from '@/lib/listing-action-error';
import { normalizeListingTags, TAG_LENGTH_HINT, tagSeparators, tagTooLong } from '@/lib/listing-tags';
import SellerAtAGlance from '@/components/listings/SellerAtAGlance';
import SellerShareControls from '@/components/listings/SellerShareControls';
import {useEvaluationOnlyStockVerification} from '@/hooks/useEvaluationOnlyStockVerification';
import SellerLicenseSelection from '@/components/seller-workspace/SellerLicenseSelection';
import {createStandardSelection,hasEvaluationOnlySelection,isCompleteLicenseSelection,licenseSelectionInvalid,LICENSE_SELECTION_INVALID,type LicenseSelection} from '@/api/listingLicenses';
import {evaluationOnlyLicenceEnabled} from '@/lib/licenseStock';
import {authorityAvailable,getAuthorityCapabilities,getSellerWorkspaceCapabilities} from '@/api/sellerWorkspace';
import {getSellerLegalIdentity,refreshSellerLegalIdentity,legalIdentityFailure,LEGAL_IDENTITY_SUPPORT_PATH} from '@/api/sellerLegalIdentity';
import { gatewayErrorCode } from '@/api/gatewayDelivery';
import { blockerMessage } from '@/components/gateways/presentation';
import ListingGatewaySource from '@/components/gateways/ListingGatewaySource';
import type { GatewayBlocker, GatewayFile, SellerGateway } from '@/types/sellerGateway';
import Link from 'next/link';
import {sessionLifecycle} from '@/api/connector-seller-settings';
import {useAuthStore} from '@/store/auth';
import SellerTermsRefusalNotice from '@/components/legal/SellerTermsRefusalNotice';
import AcceptedTermsCoverChange from '@/components/legal/AcceptedTermsCoverChange';
import {discardTermsReturnStash,SELLER_TERMS_COPY,sellerTermsRefusal,stashForTermsReturn,takeTermsReturnStash,type SellerTermsRefusal} from '@/lib/seller-terms-refusal';

const CATEGORIES = ['Finance', 'Healthcare', 'Technology', 'Real Estate', 'Government', 'Marketing'];
const FORMATS = ['csv', 'tsv', 'jsonl', 'parquet', 'json', 'xlsx', 'other'];
const COMPLIANCE_FRAMEWORKS = ['GDPR', 'HIPAA', 'CCPA', 'SOC2', 'ISO27001'];
// The licence choice is sent only with Publish, so it survives the Terms round trip here.
const termsLicenceKey = (account: string, id: string) => `seller-terms-licence:${account}:${id}`;
const editableFields = ({ status: _status, ...fields }: EditData) => JSON.stringify(fields);
// The same rule admits a licence choice from the server and one kept for the Terms return.
const restorableLicence = (value: unknown, licensesEnabled: boolean): LicenseSelection | undefined => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const selection = value as LicenseSelection;
  return licensesEnabled || hasEvaluationOnlySelection(selection) ? selection : undefined;
};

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
  const [legalIdentity, setLegalIdentity] = useState<{account: string | undefined; country: string}>();
  const [provenanceDirty, setProvenanceDirty] = useState(false);
  const [listingVersion, setListingVersion] = useState<string | null>(null);
  const [authorityReference,setAuthorityReference]=useState<{id:string;account:string|undefined;version:string|null}|null>(null);
  const authorityVersion=authorityReference?.id===id&&authorityReference.account===account?authorityReference.version:null;
  useEffect(()=>{
    let active=true;const same=sessionLifecycle();setAuthorityReference(null);
    void (async()=>{
      try{
        if(!account||!authorityAvailable(await getAuthorityCapabilities()))return;
        if(!active||!same())return;
        const owner=await getListingAccessWindow(id);
        if(active&&same())setAuthorityReference({id,account,version:owner.authority_version_id??null});
      }catch{/* Owner recovery stays dark when unavailable. */}
    })();
    return()=>{active=false;};
  },[id,account]);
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
  const [savedData, setSavedData] = useState<EditData | null>(null);
  const [tagInput, setTagInput] = useState('');
  const unsavedChanges = !!savedData && (editableFields(data) !== editableFields(savedData) || tagInput.trim() !== '');
  const [termsRefusal, setTermsRefusal] = useState<SellerTermsRefusal | null>(null);
  const tagInputRef = useRef<HTMLInputElement>(null);
  // The key of a licence choice stored on a Terms refusal, so later changes replace it.
  const keptLicenceKey = useRef<string | null>(null);
  const [editingTag, setEditingTag] = useState<string | null>(null);
  const [rejectedTags, setRejectedTags] = useState<Set<string> | null>(null);
  const tagInputOverlong = normalizeListingTags([tagInput], { keepOverlong: true }).some(tagTooLong);
  const tagsOverlong = data.tags.some(tagTooLong) || tagInputOverlong;
  const tagsInvalid = tagsOverlong || Boolean(rejectedTags?.size);
  const [listingLicensesEnabled, setListingLicensesEnabled] = useState(false);
  const [evaluationOnlyEnabled, setEvaluationOnlyEnabled] = useState(false);
  const [licenceEdit, setLicenceEdit] = useState<{account:string|undefined;id:string;selection:LicenseSelection}>();
  const licenseSelection = licenceEdit?.account===account&&licenceEdit?.id===id ? licenceEdit.selection : createStandardSelection();
  const licenceStock = useEvaluationOnlyStockVerification(licenseSelection, evaluationOnlyEnabled);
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
  const publishDisabled = saving || savePriceBeforePublish || !licenceStock.ready || (listingLicensesEnabled && !isCompleteLicenseSelection(licenseSelection));
  const publishPriceReason = savePriceBeforePublish ? priceCopy.saveFirst
    : canPublish && belowPublicListingFloor(savedPricing?.price ?? '') ? priceCopy.savedPrice : undefined;

  const fetchListing = useCallback(async () => {
    const sameSession = sessionLifecycle();
    try {
      const [res, capabilities] = await Promise.all([getListing(id), getSellerWorkspaceCapabilities().catch(() => null)]);
      if (!sameSession()) return;
      const l = res as any;
      setListingVersion(typeof l.listing_version_id === 'string' ? l.listing_version_id : null);
      const licensesEnabled = capabilities?.listing_licenses === true;
      setListingLicensesEnabled(licensesEnabled);
      setEvaluationOnlyEnabled(evaluationOnlyLicenceEnabled(capabilities));
      const savedLicence = restorableLicence(l.license_selection, licensesEnabled);
      if (savedLicence) setLicenceEdit({account,id,selection:savedLicence});
      const stashedLicence = account ? restorableLicence(takeTermsReturnStash(termsLicenceKey(account, id)), licensesEnabled) : undefined;
      if (stashedLicence) setLicenceEdit({account,id,selection:stashedLicence});
      setListingSlug(typeof l.slug === 'string' ? l.slug : undefined);
      setHasStoredFormat(Boolean(l.data_format));
      const storedPrice = l.pricing?.price ?? l.price ?? (floorEnabled ? undefined : 10);
      const pricingType = l.pricing?.pricing_type ?? l.pricing_type ?? 'one_time';
      const price = String(storedPrice ?? '');
      setSavedPricing({price, pricing_type: pricingType, storedPrice});
      setTagInput('');
      setEditingTag(null);
      setRejectedTags(null);
      const loaded: EditData = {
        title: l.title || '',
        description: l.description || '',
        category: l.category || 'Technology',
        tags: normalizeListingTags(l.tags ?? [], { keepOverlong: true }),
        price,
        pricing_type: pricingType,
        data_format: l.data_format ?? '',
        source_row_count: l.source_row_count ?? l.row_count ?? 0,
        compliance_frameworks: l.compliance_frameworks || [],
        compliance_notes: l.compliance_notes || '',
        status: l.status || 'draft',
      };
      setData(loaded);
      setSavedData(loaded);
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

  const updateTags = (tags: string[]) => {
    update({ tags });
    setRejectedTags(previous => {
      const remaining = tags.filter(tag => previous?.has(tag));
      return remaining.length ? new Set(remaining) : null;
    });
  };

  const clearTagInput = () => {
    setTagInput('');
    setEditingTag(null);
  };

  const commitTag = (text: string) => {
    const tags = editingTag === null
      ? [...data.tags, text]
      : data.tags.map(tag => tag === editingTag ? text : tag);
    updateTags(normalizeListingTags(tags, { keepOverlong: true }));
    clearTagInput();
  };

  const removeTag = (tag: string) => {
    updateTags(data.tags.filter(value => value !== tag));
    if (editingTag === tag) clearTagInput();
  };

  const toggleFramework = (fw: string) => {
    if (data.compliance_frameworks.includes(fw)) {
      update({ compliance_frameworks: data.compliance_frameworks.filter((f) => f !== fw) });
    } else {
      update({ compliance_frameworks: [...data.compliance_frameworks, fw] });
    }
  };

  const handleSave = async () => {
    if (descriptionTooLong(data.description) || tagsInvalid || editingTag !== null) return;
    setPriceError(null);
    if (cents === undefined && data.price !== savedPricing?.price) {
      setPriceError(floorEnabled ? priceCopy.amountFormat : priceCopy.legacyAmountFormat);
      return;
    }
    const price = cents === undefined ? savedPricing?.storedPrice : cents / 100;
    setActionError(null);
    setRejectedTags(null);
    setSaving(true);
    const submittedFormat = data.data_format;
    const submitted = data;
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
      setSavedData(previous => previous && { ...submitted, status: previous.status });
      setSummaryRevision(value => value + 1);
      toast('Listing saved', 'success');
    } catch (err: unknown) {
      const refusal = publicPriceRefusal(err, priceCopy);
      const invalidTags = listingTagValidationError(err, data.tags);
      if (refusal) setPriceError(refusal);
      else if (invalidTags) setRejectedTags(invalidTags);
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
      setLegalIdentity(identity.status === 'known' ? { account, country: identity.jurisdiction } : undefined);
      if (identity.status === 'known') return { ...rest, identity_version: identity.version };
    } catch { /* the publish response reports any identity refusal */ }
    return rest;
  };

  const handlePublish = async () => {
    // Publish is hidden while the gateway source is being changed; the Terms retry must not bypass that.
    if (!canPublish || savePriceBeforePublish || !licenceStock.ready) return;
    setActionError(null);
    setSaving(true);
    // A Terms notice stays mounted, its retry disabled, until this attempt settles, so focus is kept.
    setPublishError(null); setPublishBlockers([]);
    try {
      if (listingLicensesEnabled) await publishListing(id, await withLegalIdentityVersion(licenseSelection));
      else await publishListing(id);
      setTermsRefusal(null);
      if (account) discardTermsReturnStash(termsLicenceKey(account, id));
      keptLicenceKey.current = null;
      toast('Listing published', 'success');
      notifyCapabilitiesChanged();
      setData((prev) => ({ ...prev, status: 'published' }));
      setSavedData((prev) => prev && { ...prev, status: 'published' });
    } catch (err: any) {
      const termsFailure = sellerTermsRefusal(err);
      if (termsFailure) {
        // Nothing was published; keep the unsaved licence choice for the return from the Terms page.
        if (termsFailure === 'acceptance_required' && account && (listingLicensesEnabled || hasEvaluationOnlySelection(licenseSelection))) {
          keptLicenceKey.current = termsLicenceKey(account, id);
          stashForTermsReturn(keptLicenceKey.current, licenseSelection);
        }
        setTermsRefusal(termsFailure);
        return;
      }
      setTermsRefusal(null);
      const code = gatewayErrorCode(err);
      const identityFailure = listingLicensesEnabled ? legalIdentityFailure(err) : 'other';
      const priceRefusal = publicPriceRefusal(err, priceCopy);
      const provenance = publicationRefusal(err, locale === 'zh-Hans');
      if (provenance) setPublishError(provenance);
      else if (licenseSelectionInvalid(err)) setPublishError(LICENSE_SELECTION_INVALID);
      else if (priceRefusal) setPublishError(priceRefusal);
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

  const version = listingVersion || authorityVersion;
  if (loading) {
    return (
      <div className="flex justify-center py-12">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-[#3F51B5] border-t-transparent"></div>
      </div>
    );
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
          onClick={() => {
            if (!provenanceDirty || window.confirm(provenanceCopy.leave[locale === 'zh-Hans' ? 1 : 0])) router.push('/dashboard/listings');
          }}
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
            <label htmlFor="listing-title" className="block text-sm font-medium text-gray-700 mb-1">Title</label>
            <input
              id="listing-title"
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
            <label htmlFor="listing-tags" className="block text-sm font-medium text-gray-700 mb-1">Tags</label>
            <div className="flex gap-2 mb-2">
              <input
                id="listing-tags"
                ref={tagInputRef}
                type="text"
                value={tagInput}
                disabled={saving}
                aria-invalid={tagsInvalid || rejectedTags !== null}
                aria-describedby="listing-tags-hint"
                onChange={(e) => setTagInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                  if (e.key === 'Enter') { e.preventDefault(); commitTag(tagInput); }
                }}
                onPaste={(e) => {
                  const text = e.clipboardData.getData('text/plain');
                  if (!tagSeparators.test(text)) return;
                  e.preventDefault();
                  const { selectionStart, selectionEnd } = e.currentTarget;
                  commitTag(tagInput.slice(0, selectionStart ?? tagInput.length) + text + tagInput.slice(selectionEnd ?? tagInput.length));
                }}
                className="min-w-0 flex-1 rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#3F51B5]"
                placeholder="Add a tag"
              />
              <button type="button" disabled={saving} onClick={() => commitTag(tagInput)} className="rounded-lg border border-gray-300 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50">
                {editingTag === null ? 'Add' : 'Update tag'}
              </button>
              {editingTag !== null && <button type="button" disabled={saving} onClick={clearTagInput} className="text-sm text-gray-700">Cancel</button>}
            </div>
            {data.tags.length > 0 && (
              <ul aria-label="Listing tags" className="flex flex-wrap gap-2">
                {data.tags.map(tag => {
                  const tooLong = tagTooLong(tag);
                  const invalid = tooLong || rejectedTags?.has(tag);
                  return (
                    <li key={tag} className={`inline-flex min-w-0 items-center gap-2 rounded-full px-3 py-1 text-xs font-medium ${invalid ? 'max-w-full bg-amber-100 text-amber-950' : 'max-w-[200px] bg-[#E8EAF6] text-[#3F51B5]'}`}>
                      <span title={tag} className={invalid ? 'min-w-0 wrap-anywhere' : 'truncate whitespace-nowrap'}>{tag}</span>
                      {invalid && <>
                        <span className="shrink-0">{tooLong ? 'Too long' : 'Invalid tag'}</span>
                        <button type="button" disabled={saving || editingTag !== null} aria-label={`Edit tag ${tag}`} className="shrink-0 underline"
                          onClick={() => { setEditingTag(tag); setTagInput(tag); tagInputRef.current?.focus(); }}>Edit</button>
                      </>}
                      <button type="button" disabled={saving} aria-label={`Remove tag ${tag}`} onClick={() => removeTag(tag)} className="shrink-0 hover:underline">&times;</button>
                    </li>
                  );
                })}
              </ul>
            )}
            <div id="listing-tags-hint" className="mt-2 space-y-1 text-xs">
              <p className={tagsOverlong ? 'font-medium text-amber-900' : 'text-gray-500'}>{TAG_LENGTH_HINT}</p>
              <div aria-live="polite" className="font-medium text-amber-900">
                {tagsOverlong && <p>Shorten or remove tags over the limit to save.</p>}
                {rejectedTags !== null && <p>{rejectedTags.size ? 'Edit or remove the marked tags to save.' : 'Review your tags and try saving again.'}</p>}
                {editingTag !== null && <p>Update or cancel the tag edit before saving.</p>}
              </div>
            </div>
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

      {(listingLicensesEnabled || hasEvaluationOnlySelection(licenseSelection)) && <SellerLicenseSelection key={JSON.stringify([account,id])} value={licenseSelection} onChange={selection=>{
        // A choice kept for the Terms return is replaced by the seller's latest change.
        const kept = account ? termsLicenceKey(account, id) : null;
        if (kept && keptLicenceKey.current === kept) stashForTermsReturn(kept, selection);
        setLicenceEdit({account,id,selection});
      }} disabled={saving} evaluationOnlyEnabled={evaluationOnlyEnabled} />}

      {data.status === 'draft' && <ListingGatewaySource listingId={id} onSourceDirty={onSourceDirty} onSourceSaved={onSourceSaved} />}

      <SellerAtAGlance listingId={id} slug={listingSlug} active={!saving} revision={summaryRevision} />
      {account && (data.status === 'published' || data.status === 'unlisted') &&
        <SellerProvenance onDirty={setProvenanceDirty} listingTitle={savedData?.title}
          legalCountry={legalIdentity?.account === account ? legalIdentity?.country : undefined} target={version
          ? { kind: 'listing_version', listing_id: id, listing_version_id: version }
          : { kind: 'legacy_listing', listing_id: id }} />}

      {/* Actions */}
      <PurchaserReview versionId={authorityVersion} />
      {publishPriceReason && <p role="status" className="text-sm text-amber-900">{publishPriceReason}</p>}
      {termsRefusal && <SellerTermsRefusalNotice refusal={termsRefusal} returnPath={`/dashboard/listings/${encodeURIComponent(id)}/edit`}
        message={unsavedChanges ? (termsRefusal === 'acceptance_required' ? SELLER_TERMS_COPY.acceptanceRequiredUnsaved : SELLER_TERMS_COPY.checkUnavailableUnsaved) : undefined}
        onRetry={() => void handlePublish()} retryDisabled={publishDisabled || !canPublish} className="rounded border border-red-300 p-3 text-red-700" />}
      {publishError && <div role="alert" className="rounded border border-red-300 p-3 text-red-700"><p>{publishError}</p>{publishBlockers.length > 0 && <ul className="list-disc pl-6">{publishBlockers.map((blocker, index) => <li key={`${blocker.code}-${blocker.file_id ?? index}`}>{blockerMessage(blocker, sourceFiles)}</li>)}</ul>}</div>}
      {canPublish && savedGateway && !savedGateway.identity_ack_at && <p className="rounded border border-amber-300 p-3 text-sm">Before this listing goes live: after purchase, buyers learn your door hostname and certificate. Use a neutral hostname. <Link href={`/dashboard/gateways/${encodeURIComponent(savedGateway.gateway_id)}`} className="text-indigo-700 underline">Review and acknowledge the gateway identity notice</Link>.</p>}
      <div className="flex items-center justify-between bg-white rounded-xl border border-gray-200 shadow-sm px-6 py-4">
        <div className="text-sm text-gray-500">
          Status: <span className="font-medium text-gray-900 capitalize">{data.status.replace('_', ' ')}</span>
        </div>
        <div className="flex flex-col items-end gap-2">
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
              disabled={publishDisabled}
              className="rounded-lg border border-yellow-300 px-4 py-2 text-sm font-medium text-yellow-700 hover:bg-yellow-50 disabled:opacity-50"
            >
              Publish
            </button>
          )}
          <button
            onClick={handleSave}
            disabled={saving || descriptionTooLong(data.description) || tagsInvalid || editingTag !== null}
            className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
          >
            {saving ? 'Saving...' : floorEnabled && data.status !== 'draft' ? priceCopy.saveChanges : 'Save Draft'}
          </button>
        </div>
        {/* Published or unlisted listings have been published before; a draft's first publication keeps its own Terms step. */}
        {(data.status === 'published' || data.status === 'unlisted') && <AcceptedTermsCoverChange />}
        </div>
      </div>
    </div>
  );
}
