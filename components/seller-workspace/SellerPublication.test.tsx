// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {publicListingPriceCopy} from '@/lib/public-listing-price';
import SellerPublication from './SellerPublication';
import SellerApproval from './SellerApproval';
import * as storageTerms from '@/lib/workspaceStorage';
import type {SellerWorkspaceConnection} from '@/api/sellerWorkspace';
import type {ApprovalReceipt, ListingReview} from '@/api/sellerListingReview';
import {nativeClient} from '@/api/connector-seller-settings';
import {useAuthStore} from '@/store/auth';
import {instrument,id,hash} from '@/tests/fixtures/seller-authority';
import {createStandardSelection} from '@/api/listingLicenses';
import {signInstruments} from '@/api/seller-batch-signing';
import {useSellerSwitches} from '@/hooks/useSellerSwitches';
import type {User} from '@/types';
const api=vi.hoisted(()=>({readPublication:vi.fn(),publishListing:vi.fn()}));
vi.mock('@/api/sellerListingPublication',()=>api);
vi.mock('@/api/seller-batch-signing',async original=>({...await original<typeof import('@/api/seller-batch-signing')>(),signInstruments:vi.fn()}));
vi.mock('@/hooks/useSellerSwitches',async original=>({...await original<typeof import('@/hooks/useSellerSwitches')>(),useSellerSwitches:vi.fn()}));
const summary = vi.hoisted(() => ({fetchSummaryPreview: vi.fn(), fetchBuyerSummary: vi.fn()}));
vi.mock('@/lib/api', async original => ({...await original<object>(), ...summary}));
const approval={id:'approval',review_hash:'a',render_hash:'b'} as ApprovalReceipt;
const publication={title:'Retail',slug:'retail',status:'published',is_listed:true};
afterEach(() => {
  expect(screen.queryByRole('dialog', { name: 'Re-authenticate' })).toBeNull();
  expect(screen.queryByPlaceholderText('Enter code')).toBeNull();
});
afterEach(()=>{cleanup();vi.unstubAllEnvs();vi.restoreAllMocks();});
beforeEach(()=>{vi.resetAllMocks();api.readPublication.mockResolvedValue({publication_available:true,publication:null});summary.fetchSummaryPreview.mockRejectedValue(new Error('No summary'));summary.fetchBuyerSummary.mockResolvedValue({at_a_glance:null,license_display:null});});
it('requires a click and the approved render before publishing',async()=>{
  const view=render(<SellerPublication approval={approval} active rendered={false}/>);
  const button=await screen.findByRole('button',{name:'Publish this listing'});
  expect((button as HTMLButtonElement).disabled).toBe(true);expect(api.publishListing).not.toHaveBeenCalled();
  expect(screen.getByText('Wait for the saved review to finish loading before publishing.')).toBeTruthy();
  view.rerender(<SellerPublication approval={approval} active rendered/>);
  const changed=vi.fn();window.addEventListener('capabilities:changed',changed);
  api.publishListing.mockResolvedValue(publication);fireEvent.click(button);
  await screen.findByText(/published and available/);
  expect(changed).toHaveBeenCalledOnce();window.removeEventListener('capabilities:changed',changed);
  expect(api.publishListing).toHaveBeenCalledOnce();expect(screen.getByRole('link',{name:'View separately attributed current public display: Retail'}).getAttribute('href')).toBe('/listings/retail');
});
it('restores publication status without publishing again',async()=>{
  api.readPublication.mockResolvedValue({publication_available:false,publication});
  render(<SellerPublication approval={approval} active rendered/>);
  await screen.findByText(/published and available/);expect(api.publishListing).not.toHaveBeenCalled();
  expect(screen.queryByText(/approved listing is private/)).toBeNull();
});
it('keeps publication retryable after a malformed 422',async()=>{
  api.publishListing.mockRejectedValueOnce({isAxiosError:true,response:{status:422,data:{detail:[{loc:{}}]}}}).mockResolvedValueOnce(publication);
  render(<SellerPublication approval={approval} active rendered/>);
  const publish=await screen.findByRole<HTMLButtonElement>('button',{name:'Publish this listing'});
  fireEvent.click(publish);
  await screen.findByRole('alert');
  expect(publish.disabled).toBe(false);
  fireEvent.click(publish);
  await screen.findByText(/published and available/);
});
it('keeps the same identity when publication outcome is unknown',async()=>{
  api.publishListing.mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce(publication);
  render(<SellerPublication approval={approval} active rendered/>);
  fireEvent.click(await screen.findByRole('button',{name:'Publish this listing'}));await screen.findByRole('alert');
  fireEvent.click(screen.getByRole('button',{name:'Publish this listing'}));await screen.findByText(/published and available/);
  expect(api.publishListing.mock.calls[0][1]).toBe(api.publishListing.mock.calls[1][1]);
});
it('blocks a stale approval and ignores success after leaving the page',async()=>{
  api.publishListing.mockRejectedValueOnce({isAxiosError:true,response:{status:409}});
  const view=render(<SellerPublication approval={approval} active rendered/>);
  fireEvent.click(await screen.findByRole('button',{name:'Publish this listing'}));await screen.findByRole('alert');
  expect((screen.getByRole('button',{name:'Publish this listing'}) as HTMLButtonElement).disabled).toBe(true);
  view.unmount();let finish!:(value:unknown)=>void;
  api.publishListing.mockReturnValue(new Promise(resolve=>{finish=resolve;}));
  const late=render(<SellerPublication approval={approval} active rendered/>);
  fireEvent.click(await screen.findByRole('button',{name:'Publish this listing'}));
  late.rerender(<SellerPublication approval={approval} active={false} rendered/>);
  await act(async()=>finish(publication));expect(screen.queryByText(/published and available/)).toBeNull();
});
it('retains the first-publication conflict guidance for stale licence acceptance',async()=>{
  api.publishListing.mockRejectedValueOnce({isAxiosError:true,response:{status:409,data:{detail:{code:'LICENSE_ACCEPTANCE_STALE'}}}});
  render(<SellerPublication approval={approval} active rendered/>);
  fireEvent.click(await screen.findByRole('button',{name:'Publish this listing'}));
  expect((await screen.findByRole('alert')).textContent).toBe('The listing or files changed. Refresh the saved review and approve it again.');
  expect(screen.queryByRole('link',{name:'Contact support'})).toBeNull();
});
it.each([
  ['SELLER_LEGAL_IDENTITY_REQUIRED','Your legal name and country are not saved',false],
  ['LEGAL_IDENTITY_CONFLICT','quick check by our support team',true],
])('maps %s without marking the approval stale',async(code,message,support)=>{
  api.publishListing.mockRejectedValueOnce({response:{status:409,data:{detail:{code,sources:['Private Name']}}}});
  render(<SellerPublication approval={approval} active rendered/>);
  fireEvent.click(await screen.findByRole('button',{name:'Publish this listing'}));
  expect((await screen.findByRole('alert')).textContent).toContain(message);
  expect(document.body.textContent).not.toContain('Private Name');
  expect((screen.getByRole('button',{name:'Publish this listing'}) as HTMLButtonElement).disabled).toBe(false);
  expect(Boolean(screen.queryByRole('link',{name:'Contact support'}))).toBe(support);
});
it('maps identity 503 to retry without marking the approval stale',async()=>{
  api.publishListing.mockRejectedValueOnce({response:{status:503,data:{detail:{code:'IDENTITY_SERVICE_UNAVAILABLE'}}}});
  render(<SellerPublication approval={approval} active rendered/>);
  fireEvent.click(await screen.findByRole('button',{name:'Publish this listing'}));
  expect((await screen.findByRole('alert')).textContent).toContain('Retry publishing');
  expect((screen.getByRole('button',{name:'Publish this listing'}) as HTMLButtonElement).disabled).toBe(false);
});
it('shows the current sample count and preview on a first-publication receipt when samples are enabled', async () => {
  const sampled = {...approval, sample_decision: 'member_files' as const};
  const review = {approval: sampled, confirmation_version: 'seller-listing-confirmation-v2'} as ListingReview;
  const receipt = {...publication, listing_id: 'workspace-listing'};
  api.readPublication.mockResolvedValue({publication_available: false, publication: receipt});
  summary.fetchSummaryPreview.mockResolvedValue({state: 'approved', at_a_glance: {}});
  summary.fetchBuyerSummary.mockResolvedValue({at_a_glance: null, license_display: null, sample_files: [{
    index: 0, key_basename: 'current.csv', size: 23, binding: 'size_only', state: 'available', url: '/sample/0',
  }]});
  const view = render(<SellerApproval review={review} active rendered showSample />);
  expect((await screen.findByRole('link', {name: 'current.csv'})).getAttribute('href')).toBe('/sample/0');
  expect(screen.getByText('1 free sample file is part of the purchased set.')).toBeTruthy();
  expect(screen.queryByText('Selected sample fields')).toBeNull();

  view.rerender(<SellerApproval review={review} active rendered showSample={false} />);
  expect(screen.queryByRole('link', {name: 'current.csv'})).toBeNull();
  expect(screen.queryByText('1 free sample file is part of the purchased set.')).toBeNull();
  expect(screen.queryByText('Selected sample fields')).toBeNull();
  expect(screen.getByText(/published and available/)).toBeTruthy();
  expect(summary.fetchBuyerSummary).toHaveBeenCalledOnce();
});
it('keeps none-publication markup unchanged with the widened receipt',async()=>{
 api.readPublication.mockResolvedValue({publication_available:false,publication});
 const first=render(<SellerPublication approval={approval} active rendered/>);await screen.findByText(/published and available/);
 const legacy=first.container.innerHTML;first.unmount();
 const second=render(<SellerPublication approval={{...approval,sample_decision:'none'}} active rendered/>);await screen.findByText(/published and available/);
 expect(second.container.innerHTML).toBe(legacy);
});
it('keeps publish disabled until covenant authority and signer facts are complete',async()=>{
 const licensed={...approval,license_selection:createStandardSelection()};
 render(<SellerPublication approval={licensed} active rendered/>);
 const button=await screen.findByRole('button',{name:'Publish this listing'});
 expect((button as HTMLButtonElement).disabled).toBe(true);fireEvent.click(button);expect(api.publishListing).not.toHaveBeenCalled();
 expect(screen.getByText(/covenant and authority not confirmed/)).toBeTruthy();
});
it('keeps publish blocked if the saved licence has no legal identity version',async()=>{
 const licensed={...approval,license_selection:{...createStandardSelection(),seller_acceptance:{signer_name:'Seller',signer_title:'Owner',authority_confirmed:true}}};
 render(<SellerPublication approval={licensed} active rendered/>);
 expect((await screen.findByRole('button',{name:'Publish this listing'}) as HTMLButtonElement).disabled).toBe(true);
 expect(screen.getByText(/legal identity and licence choice are not yet saved together/)).toBeTruthy();
});
it('opens the verified custom document through the listing disclosure',async()=>{
 const licensed={...approval,license_selection:{...createStandardSelection(),kind:'custom' as const}};
 const listed={...publication,listing_id:'11111111-1111-4111-8111-111111111111'};
 api.readPublication.mockResolvedValue({publication_available:false,publication:listed});
 render(<SellerPublication approval={licensed} active rendered/>);
 expect((await screen.findByRole('link',{name:'Open verified custom licence on listing'})).getAttribute('href')).toBe('/listings/retail');
});

it('puts publication refresh on its own spaced line',async()=>{
 api.readPublication.mockResolvedValue({publication_available:true,publication:null});
 render(<SellerPublication approval={approval} active rendered/>);
 await screen.findByRole('button',{name:'Publish this listing'});
 expect(screen.getByRole('button',{name:'Refresh publication status'}).className).toContain('block w-fit pt-2');
});

it('waits for preparation recovery and forwards the signed preparation on the website publish action',async()=>{
  useAuthStore.setState({token:'native-session'});
  const row={...instrument(),status:'signed',signing_required:false,acceptance_id:id(20),signed_coverage_hash:hash};
  const named={...approval,id:row.binding.approval_id,draft_id:row.binding.draft_id,draft_version:3,render_hash:hash};
  let finish!:(value:unknown)=>void;
  const get=vi.spyOn(nativeClient,'get').mockReturnValue(new Promise(resolve=>{finish=resolve;}));
  try {
    render(<SellerPublication approval={named} active rendered/>);
    const button=await screen.findByRole('button',{name:'Publish this listing'});
    expect((button as HTMLButtonElement).disabled).toBe(true);
    await act(async()=>finish({data:row}));await screen.findByText('Ready to publish');
    api.publishListing.mockResolvedValue(publication);fireEvent.click(button);
    await screen.findByText('Published');
    expect(api.publishListing).toHaveBeenCalledWith(named,expect.any(String),expect.any(AbortSignal),row.id);
  } finally {get.mockRestore();}
});

// #1433 returns a structured stale conflict for prepare/publish, and a string when preparation signing is unavailable.
it.each([
  {kind:'description'},
  {kind:'sample signed separately'},
  {kind:'sample with licence carry', carries:true},
  {kind:'sample with stale acceptance at preparation', refusedAt:'preparation', detail:{code:'LICENSE_ACCEPTANCE_STALE'}},
  {kind:'sample with signing unavailable at preparation', refusedAt:'preparation', detail:'LICENSE_SIGNING_UNAVAILABLE'},
  {kind:'sample with stale carried acceptance at publication', carries:true, refusedAt:'publication', detail:{code:'LICENSE_ACCEPTANCE_STALE'}},
])('handles the licensed successor ($kind)',async({kind,carries,refusedAt,detail})=>{
  const sampleAmendment = kind !== 'description';
  const {publishListing}=await vi.importActual<typeof import('@/api/sellerListingPublication')>('@/api/sellerListingPublication');
  useAuthStore.setState({user:{id:id(99)} as User,token:'synthetic-session'});
  vi.mocked(useSellerSwitches).mockReturnValue({seller:true,bulk:true,effects:true});
  const fixture=instrument();
  // Standing covenant 1.2 can be read from an approval but cannot be issued by the web signer.
  const licenseSelection={...fixture.license_selection,identity_version:2};
  if (typeof detail==='object') Object.assign(licenseSelection,{covenant_version:'1.2',covenant_sha256:hash});
  const reviewHash = 'd'.repeat(64);
  const row={...fixture,binding:{...fixture.binding,base_version_id:id(53),
    ...(sampleAmendment ? {sample_set_hash:reviewHash} : {})},
    license_selection:licenseSelection};
  const named: ApprovalReceipt={
    ...approval,id:row.binding.approval_id,draft_id:row.binding.draft_id,draft_version:row.binding.draft_version,
    render_hash:hash,review_hash:reviewHash,base_listing_version_id:id(53),license_selection:row.license_selection,
    ...(sampleAmendment?{sample_amendment:{purpose:'sample_amendment',state_action_id:id(55),decision:'member_files',before:[],
      after:[{index:0,asset_id:id(54),sha256:hash}],ai_preview:{consent_revision:0,enabled:false,grant_ids:[],profile:null}}}:{}),
  };
  const signed={...row,status:'signed' as const,signing_required:false,acceptance_id:id(20),signed_coverage_hash:hash};
  const carry = {source_version_id: id(53), source_acceptance_id: signed.acceptance_id};
  vi.mocked(signInstruments).mockResolvedValue([signed]);
  vi.spyOn(nativeClient,'get').mockImplementation(async path=>{
    if(path==='/seller-workspace/listing-preparation')throw notFound;
    if(path.endsWith('?format=json'))return {data:{full_text:'Synthetic licence text'}};
    throw notFound;
  });
  const post=vi.spyOn(nativeClient,'post').mockImplementation(async path=>{
    if(path===`/seller-workspace/listing-${refusedAt}`)throw {isAxiosError:true,response:{status:409,data:{detail}}};
    if(path==='/seller-workspace/listing-preparation')return {data:carries
      ? {...signed, binding: {...row.binding, licence_carry: carry}} : row};
    if(path==='/seller-workspace/listing-publication')return {data:{...publication,id:id(50),
      ...(sampleAmendment?{purpose:'sample_amendment'}:{}),...(carries ? {licence_carry: carry} : {}),
      approval_id:named.id,listing_id:row.binding.listing_id,listing_version_id:row.binding.version_id,
      review_hash:named.review_hash,render_hash:named.render_hash,published_at:'2026-10-01T00:00:00Z'}};
    throw Error(`Unexpected POST ${path}`);
  });
  api.publishListing.mockImplementationOnce(publishListing);

  const onPublished=vi.fn();
  render(<SellerPublication approval={named} active rendered standalone onPublished={onPublished}/>);
  const prepare=await screen.findByRole<HTMLButtonElement>('button',{name:'Prepare for publishing'});
  const publish=screen.getByRole<HTMLButtonElement>('button',{name:sampleAmendment?'Publish sample change':'Publish this listing'});
  await waitFor(()=>expect(prepare.disabled).toBe(false));
  expect(publish.disabled).toBe(true);
  fireEvent.click(publish);
  expect(post).not.toHaveBeenCalled();
  fireEvent.click(prepare);
  if (refusedAt==='preparation') {
    const alert=await screen.findByRole('alert');
    expect(alert.textContent).toContain(detail==='LICENSE_SIGNING_UNAVAILABLE'
      ? 'Licence signing is currently unavailable for this sample change. No sample change was published.'
      : 'We could not verify the licence acceptance for this sample change. No sample change was published.');
    expect(screen.getByRole('link',{name:'Contact support'}).getAttribute('href')).toBe('/support');
    expect(screen.queryByText(/Choose a licence|Prepare and sign/)).toBeNull();
    expect(screen.queryByRole('button',{name:'Sign licence'})).toBeNull();
    expect(publish.disabled).toBe(true);
    expect(api.publishListing).not.toHaveBeenCalled();
    expect(onPublished).not.toHaveBeenCalled();
    return;
  }
  if (carries) {
    await screen.findByText('Your existing licence acceptance covers this sample change.');
    expect(vi.mocked(signInstruments)).not.toHaveBeenCalled();
  } else {
    const sign=await screen.findByRole<HTMLButtonElement>('button',{name:'Sign licence'});
    expect(publish.disabled).toBe(true);
    expect(sign.disabled).toBe(false);
    fireEvent.click(sign);
  }
  await waitFor(()=>expect(publish.disabled).toBe(false));
  fireEvent.click(publish);
  if (refusedAt==='publication') {
    const alert=await screen.findByRole('alert');
    expect(alert.textContent).toContain('We could not verify the licence acceptance for this sample change. No sample change was published.');
    expect(screen.getByRole('link',{name:'Contact support'}).getAttribute('href')).toBe('/support');
    expect(screen.queryByText(/existing licence acceptance covers|approve it again|Choose a licence|Prepare and sign/)).toBeNull();
    expect(screen.queryByText(/published and available/)).toBeNull();
    expect(screen.queryByRole('button',{name:'Sign licence'})).toBeNull();
    expect(publish.disabled).toBe(true);
    expect(onPublished).not.toHaveBeenCalled();
  } else await screen.findByText(/published and available/);
  expect(post).toHaveBeenLastCalledWith('/seller-workspace/listing-publication',expect.objectContaining({
    approval_id:named.id,preparation_id:signed.id,review_hash:named.review_hash,render_hash:named.render_hash,
  }),expect.anything());
});

it('retains the permitted unsigned sample-amendment publish request',async()=>{
  const named: ApprovalReceipt={...approval,draft_id:id(101),base_listing_version_id:id(53),
    sample_amendment:{purpose:'sample_amendment',state_action_id:id(55),decision:'none',before:[],after:[],ai_preview:{consent_revision:0,enabled:false,grant_ids:[],profile:null}}};
  api.publishListing.mockResolvedValue(publication);
  render(<SellerPublication approval={named} active rendered standalone/>);
  fireEvent.click(await screen.findByRole('button',{name:'Publish sample change'}));
  await screen.findByText(/published and available/);
  expect(api.publishListing).toHaveBeenCalledWith(named,expect.any(String),expect.any(AbortSignal),undefined);
  expect(screen.queryByRole('button',{name:'Prepare for publishing'})).toBeNull();
});

// POST preparation omits the selection; GET recovery adds JSON null when
// the saved approval has no selection. Neither wire contains JS undefined.
const {license_selection: _selection,...prepared}=instrument();
const namedApproval={...approval,id:prepared.binding.approval_id,draft_id:prepared.binding.draft_id,draft_version:3,render_hash:hash};
const notFound={isAxiosError:true,response:{status:404,data:{detail:'NOT_FOUND'}}};
function namedReads() {
  useAuthStore.setState({token:'native-session'});
  return vi.spyOn(nativeClient,'get').mockRejectedValue(notFound);
}
const descriptionSuccessor: ApprovalReceipt = { ...namedApproval, base_listing_version_id: id(53) };

it.each([notFound, { isAxiosError: true, response: { status: 404, data: { detail: 'UNAVAILABLE' } } }])(
  'keeps an ordinary description successor private when no signed preparation is available', async unavailable => {
    namedReads().mockRejectedValue(unavailable);
    const post = vi.spyOn(nativeClient, 'post');
    render(<SellerPublication approval={descriptionSuccessor} active rendered standalone/>);
    const publish = await screen.findByRole<HTMLButtonElement>('button', { name: 'Publish this listing' });
    await screen.findByText(/Publishing this change requires a signed licence for this approval/);
    if (unavailable === notFound) await screen.findByText('No signed licence preparation was found for this approval.');
    else await waitFor(() => expect(screen.queryByRole('region', { name: 'Listing preparation' })).toBeNull());
    expect(publish.disabled).toBe(true);
    fireEvent.click(publish);
    expect(screen.queryByRole('button', { name: 'Prepare for publishing' })).toBeNull();
    expect(api.publishListing).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
    expect(screen.queryByText(/approve it again/)).toBeNull();
  }
);

it('allows an unsigned authority successor with an unchanged sub-floor price', async () => {
  vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', 'true');
  const successor = { ...descriptionSuccessor, authority_version_id: id(54) };
  namedReads();
  api.publishListing.mockResolvedValue(publication);
  render(<SellerPublication approval={successor} firstPublicationPrice="249.99" active rendered standalone/>);
  const publish = await screen.findByRole<HTMLButtonElement>('button', { name: 'Publish this listing' });
  await waitFor(() => expect(publish.disabled).toBe(false));
  fireEvent.click(publish);
  await screen.findByText(/published and available/);
  expect(api.publishListing).toHaveBeenCalledWith(successor, expect.any(String), expect.any(AbortSignal), undefined);
});

it.each(['approval', 'base', 'matching'])('checks the %s binding of a recovered signed successor preparation', async binding => {
  const row = { ...prepared, status: 'signed', signing_required: false, acceptance_id: id(20), signed_coverage_hash: hash,
    binding: { ...prepared.binding, approval_id: binding === 'approval' ? id(299) : descriptionSuccessor.id,
      base_version_id: binding === 'base' ? id(55) : descriptionSuccessor.base_listing_version_id } };
  namedReads().mockResolvedValue({ data: row });
  api.publishListing.mockResolvedValue(publication);
  render(<SellerPublication approval={descriptionSuccessor} active rendered standalone/>);
  const publish = await screen.findByRole<HTMLButtonElement>('button', { name: 'Publish this listing' });
  if (binding === 'matching') {
    await waitFor(() => expect(publish.disabled).toBe(false));
    fireEvent.click(publish);
    await screen.findByText(/published and available/);
    expect(api.publishListing).toHaveBeenCalledWith(descriptionSuccessor, expect.any(String), expect.any(AbortSignal), row.id);
  } else {
    await screen.findByText(/Preparation could not be confirmed/);
    expect(publish.disabled).toBe(true);
    fireEvent.click(publish);
    expect(api.publishListing).not.toHaveBeenCalled();
  }
});

function deferred<T>() {
  let resolve!:(value:T)=>void, reject!:(error:unknown)=>void;
  const promise=new Promise<T>((yes,no)=>{resolve=yes;reject=no;});
  return {promise,resolve,reject};
}
it('blocks publish while prepare is pending and after a lost response until B2 recovers its signed ID',async()=>{
  const get=namedReads();const create=deferred<unknown>();
  const post=vi.spyOn(nativeClient,'post').mockReturnValue(create.promise);
  render(<SellerPublication approval={namedApproval} active rendered/>);
  const prepare=await screen.findByRole('button',{name:'Prepare for publishing'});
  const publish=screen.getByRole('button',{name:'Publish this listing'}) as HTMLButtonElement;
  fireEvent.click(prepare);expect(publish.disabled).toBe(true);
  fireEvent.click(publish);expect(api.publishListing).not.toHaveBeenCalled();
  await act(async()=>create.reject(new Error('timeout')));
  await screen.findByText(/Preparation could not be confirmed/);
  expect(publish.disabled).toBe(true);fireEvent.click(publish);expect(api.publishListing).not.toHaveBeenCalled();
  const recovery=deferred<unknown>();get.mockReturnValue(recovery.promise);
  fireEvent.click(screen.getByRole('button',{name:'Refresh preparation status'}));
  expect(publish.disabled).toBe(true);
  const signed={...prepared,license_selection:null,status:'signed',signing_required:false,acceptance_id:id(20),signed_coverage_hash:hash};
  await act(async()=>recovery.resolve({data:signed}));
  await waitFor(()=>expect(publish.disabled).toBe(false));
  api.publishListing.mockResolvedValue(publication);fireEvent.click(publish);
  await screen.findByText(/published and available/);
  expect(post).toHaveBeenCalledOnce();
  expect(api.publishListing).toHaveBeenCalledWith(namedApproval,expect.any(String),expect.any(AbortSignal),signed.id);
});
it('keeps publish blocked after a delayed successful preparation still needs signing',async()=>{
  namedReads();const create=deferred<unknown>();vi.spyOn(nativeClient,'post').mockReturnValue(create.promise);
  render(<SellerPublication approval={namedApproval} active rendered/>);
  fireEvent.click(await screen.findByRole('button',{name:'Prepare for publishing'}));
  const publish=screen.getByRole('button',{name:'Publish this listing'}) as HTMLButtonElement;
  expect(publish.disabled).toBe(true);
  await act(async()=>create.resolve({data:prepared}));await screen.findByText('Needs signing');
  expect(publish.disabled).toBe(true);fireEvent.click(publish);expect(api.publishListing).not.toHaveBeenCalled();
});
it('blocks prepare while ordinary publication is pending and hides it after publication',async()=>{
  namedReads();const post=vi.spyOn(nativeClient,'post');const pending=deferred<unknown>();api.publishListing.mockReturnValue(pending.promise);
  render(<SellerPublication approval={namedApproval} active rendered/>);
  const prepare=await screen.findByRole('button',{name:'Prepare for publishing'}) as HTMLButtonElement;
  fireEvent.click(screen.getByRole('button',{name:'Publish this listing'}));
  expect(prepare.disabled).toBe(true);fireEvent.click(prepare);expect(post).not.toHaveBeenCalled();
  await act(async()=>pending.resolve(publication));await screen.findByText(/published and available/);
  expect(screen.queryByRole('button',{name:'Prepare for publishing'})).toBeNull();
});
it('keeps prepare blocked after an unknown publication outcome until publication recovery',async()=>{
  namedReads();api.publishListing.mockRejectedValue(new Error('timeout'));
  render(<SellerPublication approval={namedApproval} active rendered/>);
  const prepare=await screen.findByRole('button',{name:'Prepare for publishing'}) as HTMLButtonElement;
  fireEvent.click(screen.getByRole('button',{name:'Publish this listing'}));await screen.findByRole('alert');
  expect(prepare.disabled).toBe(true);
  api.readPublication.mockResolvedValue({publication_available:true,publication});
  fireEvent.click(screen.getByRole('button',{name:'Refresh publication status'}));
  await screen.findByText(/published and available/);
  expect(screen.queryByRole('button',{name:'Prepare for publishing'})).toBeNull();
});
it('never offers prepare for a recovered ordinary publication',async()=>{
  namedReads();api.readPublication.mockResolvedValue({publication_available:true,publication});
  render(<SellerPublication approval={namedApproval} active rendered/>);
  await screen.findByText(/published and available/);
  expect(screen.queryByRole('button',{name:'Prepare for publishing'})).toBeNull();
});
it('allows named-draft website publication without preparation_id when B2 is 404 UNAVAILABLE',async()=>{
  namedReads().mockRejectedValue({isAxiosError:true,response:{status:404,data:{detail:'UNAVAILABLE'}}});
  api.publishListing.mockResolvedValue(publication);
  render(<SellerPublication approval={namedApproval} active rendered/>);
  const publish=await screen.findByRole('button',{name:'Publish this listing'}) as HTMLButtonElement;
  await waitFor(()=>expect(publish.disabled).toBe(false));
  expect(screen.queryByRole('region',{name:'Listing preparation'})).toBeNull();
  expect(screen.queryByRole('region',{name:'Workspace batch licence signing'})).toBeNull();
  fireEvent.click(publish);await screen.findByText(/published and available/);
  expect(api.publishListing).toHaveBeenCalledWith(namedApproval,expect.any(String),expect.any(AbortSignal),undefined);
});
it.each([
  [401,'FIRST_PARTY_SESSION_REQUIRED'],[403,'FORBIDDEN'],[500,'UNAVAILABLE'],[503,'UNAVAILABLE'],[404,'OTHER'],[0,'network'],
])('blocks publication on B2 failure %s %s until a successful retry',async(status,detail)=>{
  const get=namedReads().mockRejectedValue(status?{isAxiosError:true,response:{status,data:{detail}}}:new Error(detail));
  render(<SellerPublication approval={namedApproval} active rendered/>);
  await screen.findAllByRole('alert');
  const publish=screen.getByRole('button',{name:'Publish this listing'}) as HTMLButtonElement;
  expect(publish.disabled).toBe(true);fireEvent.click(publish);expect(api.publishListing).not.toHaveBeenCalled();
  get.mockRejectedValue(notFound);
  fireEvent.click(screen.getByRole('button',{name:'Refresh preparation status'}));
  await waitFor(()=>expect(publish.disabled).toBe(false));
});

it('unblocks standalone preparation after recovery confirms no publication',async()=>{
  namedReads();api.publishListing.mockRejectedValue(new Error('timeout'));
  render(<SellerPublication approval={namedApproval} active rendered/>);
  const prepare=await screen.findByRole('button',{name:'Prepare for publishing'}) as HTMLButtonElement;
  await waitFor(()=>expect(prepare.disabled).toBe(false));
  fireEvent.click(screen.getByRole('button',{name:'Publish this listing'}));await screen.findByRole('alert');
  expect(prepare.disabled).toBe(true);
  api.readPublication.mockRejectedValueOnce(new Error('status unavailable'));
  await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Refresh publication status'})));
  expect(prepare.disabled).toBe(true);
  api.readPublication.mockResolvedValue({publication_available:true,publication:null});
  fireEvent.click(screen.getByRole('button',{name:'Refresh publication status'}));
  await waitFor(()=>expect(prepare.disabled).toBe(false));
});

it.each([
  ['249.99', 'true', false],
  ['250.00', 'true', true],
  ['0', 'true', false],
  ['0,00', 'true', false],
  ['0', 'false', true],
  ['249.99', 'false', true],
] as const)('handles Workspace first publication of %s with floor %s', async (firstPublicationPrice, flag, publishes) => {
  vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', flag);
  api.publishListing.mockResolvedValue(publication);
  render(<SellerPublication approval={approval} firstPublicationPrice={firstPublicationPrice} active rendered />);
  const button = await screen.findByRole<HTMLButtonElement>('button', {name:'Publish this listing'});
  expect(button.disabled).toBe(!publishes);
  fireEvent.click(button);
  if (publishes) await screen.findByText(/published and available/);
  else expect(screen.getByText(/save your changes and review the listing again/)).toBeTruthy();
  expect(api.publishListing).toHaveBeenCalledTimes(publishes ? 1 : 0);
});

it('shows actionable guidance when the server refuses an effective price the UI cannot calculate', async () => {
  vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', 'true');
  api.publishListing.mockRejectedValueOnce({isAxiosError: true, response: {
    status:422, data:{detail:{
      code:'public_effective_price_unproven', field:'price', currency:'USD', minimum_cents:25000,
      message:'Use a fixed price for one purchase. Remove discounts or quantity terms that checkout cannot enforce.',
    }},
  }});
  render(<SellerPublication approval={approval} firstPublicationPrice="250.00" active rendered />);
  fireEvent.click(await screen.findByRole('button', {name:'Publish this listing'}));
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('Remove discounts or quantity terms that checkout cannot enforce');
  expect(screen.queryByRole('link', {name: publicListingPriceCopy.en.listingSupport})).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>('button', {name:'Publish this listing'}).disabled).toBe(false);
});

it.each([
  ['public_price_below_minimum', 'belowMinimum'],
  ['public_price_invalid', 'amountFormat'],
] as const)('directs a first publication %s refusal to the editable draft', async (code, key) => {
  vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', 'true');
  api.publishListing.mockRejectedValue({
    isAxiosError:true, response:{status:422, data:{detail:{
      code, field:'price', currency:'USD', minimum_cents:25000,
    }}},
  });
  render(<SellerPublication approval={approval} active rendered />);
  fireEvent.click(await screen.findByRole('button', {name:'Publish this listing'}));
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain(publicListingPriceCopy.en[key]);
  expect(alert.textContent).toContain('Use the Describe and price tab.');
  expect(screen.queryByRole('link', {name:publicListingPriceCopy.en.listingSupport})).toBeNull();
});

it.each([
  ['en', '0', 'true'],
  ['es', '249.99', 'true'],
  ['zh-Hans', '0', 'true'],
  ['en', '249.99', 'false'],
] as const)('uses immutable successor recovery in %s at %s with guidance %s', async (locale, price, flag) => {
  vi.spyOn(navigator, 'language', 'get').mockReturnValue(locale);
  vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', flag);
  const copy = publicListingPriceCopy[locale];
  const successor = {...descriptionSuccessor, authority_version_id:id(54)};
  namedReads();
  api.publishListing.mockRejectedValue({
    isAxiosError:true, response:{status:422, data:{detail:{
      code:'public_price_below_minimum', field:'price', currency:'USD', minimum_cents:25000,
      message:'Set the public commercial price to at least USD $250.00, then review and retry.',
    }}},
  });
  const onPublished = vi.fn();
  render(<SellerPublication approval={successor} firstPublicationPrice={price} active rendered standalone onPublished={onPublished}/>);
  const publish = await screen.findByRole<HTMLButtonElement>('button', {name:'Publish this listing'});
  await waitFor(() => expect(publish.disabled).toBe(false));
  fireEvent.click(publish);
  const alert = await screen.findByRole('alert');
  if (flag === 'true') {
    expect(alert.textContent).toContain(copy.priceReasons.belowMinimum);
    expect(alert.textContent).toContain(copy.workspaceReadOnly);
    expect(screen.getByRole('link', {name:copy.listingSupport}).getAttribute('href')).toBe('/support#email-support');
    expect(alert.textContent).not.toContain(copy.belowMinimum);
  } else {
    expect(alert.textContent).toContain('Publication could not be confirmed.');
    expect(screen.queryByRole('link', {name:copy.listingSupport})).toBeNull();
  }
  expect(alert.textContent).not.toContain('Describe and price');
  expect(screen.queryByRole('button', {name:'Describe and price'})).toBeNull();
  expect(api.publishListing).toHaveBeenCalledExactlyOnceWith(successor, expect.any(String), expect.any(AbortSignal), undefined);
  expect(onPublished).not.toHaveBeenCalled();
  expect(screen.queryByText(/published and available/)).toBeNull();
});

it('requires fresh publication consent for the exact provider, folder and connection version', async () => {
  const storage = {id:'storage', provider:'alibaba_oss', bucket:'sales', prefix:'reports', version:1} as const;
  const panel = (connection: Partial<SellerWorkspaceConnection>) =>
    <SellerPublication approval={approval} active rendered connection={connection as SellerWorkspaceConnection}/>;
  const view = render(panel(storage));
  const publish = await screen.findByRole('button',{name:'Publish this listing'}) as HTMLButtonElement;
  const checkbox = () => screen.getByRole('checkbox',{name:'I confirm ownership and accept these charges to my cloud account.'}) as HTMLInputElement;
  expect(checkbox().checked).toBe(false);
  expect(publish.disabled).toBe(true);
  expect(screen.getByText('You confirm that you own this bucket and your account pays Alibaba Cloud directly for public outbound data transfer (egress) and requests, including GET and HEAD. Buyer downloads use your bandwidth. AI Market takes no margin on these charges.')).toBeTruthy();
  expect(screen.getByText('Cloud validation is a future feature. Validation reads may incur additional charges. The terms will be shown before you enable it.')).toBeTruthy();
  for (const change of [{prefix:'weekly'},{version:2},{provider:'tencent_cos'}] as const) {
    fireEvent.click(checkbox());
    expect(publish.disabled).toBe(false);
    view.rerender(panel({...storage,...change}));
    expect(checkbox().checked).toBe(false);
    expect(publish.disabled).toBe(true);
  }
  expect(screen.getByText(/account pays Tencent Cloud/)).toBeTruthy();
  fireEvent.click(checkbox());
  const version = vi.spyOn<{disclosureVersion:string},'disclosureVersion'>(storageTerms,'disclosureVersion','get').mockReturnValue('v2');
  view.rerender(panel({...storage,provider:'tencent_cos'}));
  expect(checkbox().checked).toBe(false);
  expect(publish.disabled).toBe(true);
  version.mockRestore();
  view.rerender(panel({...storage,provider:'tencent_cos'}));
  api.publishListing.mockResolvedValue(publication);
  fireEvent.click(checkbox());
  fireEvent.click(publish);
  await screen.findByText(/published and available/);
  expect(api.publishListing).toHaveBeenCalledExactlyOnceWith(approval,expect.any(String),expect.any(AbortSignal),undefined,
    {bandwidth_cost_acknowledged:true,disclosure_version:'v1'});
});

it.each(['aws','r2'] as const)('leaves %s publication unchanged',async provider => {
  api.publishListing.mockResolvedValue(publication);
  render(<SellerPublication approval={approval} active rendered connection={{provider} as SellerWorkspaceConnection}/>);
  fireEvent.click(await screen.findByRole('button',{name:'Publish this listing'}));
  await screen.findByText(/published and available/);
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(api.publishListing).toHaveBeenCalledExactlyOnceWith(approval,expect.any(String),expect.any(AbortSignal),undefined);
});

it.each([
  ['en', 'EDITION_FILES_UNCHANGED', 'These files match the previous edition'],
  ['en', 'Listing changed', 'Start the update again'],
  ['zh-CN', 'Listing changed', '重新开始更新'],
])('requires fresh signing and handles an edition conflict in %s (%s)', async (language, detail, message) => {
  vi.stubEnv('NEXT_PUBLIC_WORKSPACE_EDITIONS_ENABLED','true');
  vi.spyOn(window.navigator,'language','get').mockReturnValue(language);
  useAuthStore.setState({user:{id:id(99)} as User,token:'synthetic-session'});
  const prepared=instrument();
  const row={...prepared, binding:{...prepared.binding,base_version_id:id(53)},
    license_selection:{...prepared.license_selection,identity_version:2}};
  const named: ApprovalReceipt = {
    ...approval, id:row.binding.approval_id, draft_id:row.binding.draft_id, draft_version:row.binding.draft_version,
    review_hash:hash, render_hash:hash, listing_id:row.binding.listing_id,base_listing_version_id:id(53),
    license_selection:row.license_selection, new_edition:{edition_name:'1.1',whats_changed:'New totals'},
  };
  const lookup=vi.spyOn(nativeClient,'get').mockResolvedValue({data:row});
  render(<SellerPublication approval={named} active rendered/>);
  const publish=await screen.findByRole<HTMLButtonElement>('button',{name:/Publish this edition|发布此版本/});
  expect(publish.disabled).toBe(true);
  if (language === 'en') {
    expect(screen.getAllByText('Earlier buyers keep the files they bought and get an email that a new edition is available. They do not get the new files.')).toHaveLength(1);
    expect(screen.getByText('Checks and quality details for the previous files do not carry over.')).toBeTruthy();
  }
  lookup.mockResolvedValue({data:{...row,status:'signed',signing_required:false,acceptance_id:id(20),signed_coverage_hash:hash}});
  fireEvent.click(await screen.findByRole('button',{name:'Refresh preparation status'}));
  await waitFor(()=>expect(publish.disabled).toBe(false));
  api.publishListing.mockRejectedValueOnce({isAxiosError:true,response:{status:409,data:{detail}}});
  fireEvent.click(publish);
  expect(await screen.findByText(new RegExp(message))).toBeTruthy();
  expect(publish.disabled).toBe(true);
});
