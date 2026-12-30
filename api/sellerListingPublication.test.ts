import {beforeEach,expect,it,vi} from 'vitest';
import {hasOwnerListings,readPublication,publishListing,readPublicationPage,setPublicationVisibility} from './sellerListingPublication';
import type {ApprovalReceipt} from './sellerListingReview';
import {nativeClient,nativeSession} from './connector-seller-settings';
import {useAuthStore} from '@/store/auth';
import {createStandardSelection} from './listingLicenses';
const api=vi.hoisted(()=>({get:vi.fn(),post:vi.fn()}));vi.mock('./client', async original => ({ ...await original<typeof import('./client')>(), api }));
const id='00000000-0000-4000-8000-000000000001';
const approval={id,review_hash:'a'.repeat(64),render_hash:'b'.repeat(64)} as ApprovalReceipt;
const receipt={id,approval_id:id,listing_id:id,listing_version_id:id,title:'Retail',slug:'retail',status:'published',is_listed:true,published_at:'2026-09-08T00:00:00Z',review_hash:approval.review_hash,render_hash:approval.render_hash};
beforeEach(()=>vi.resetAllMocks());
it('publishes only the approval binding and stable request identity',async()=>{
  api.post.mockResolvedValue({data:receipt});const signal=new AbortController().signal;
  expect(await publishListing(approval,id,signal)).toEqual(receipt);
  expect(api.post).toHaveBeenCalledWith('/seller-workspace/listing-publication',{
    request_id:id,approval_id:id,review_hash:approval.review_hash,render_hash:approval.render_hash},{signal});
});
it('includes the exact approved licence selection when the capability is enabled',async()=>{
  const license_selection={...createStandardSelection(),seller_acceptance:{signer_name:'Sam Seller',signer_title:'Director',authority_confirmed:true}};
  api.post.mockResolvedValue({data:receipt});const signal=new AbortController().signal;
  await publishListing({...approval,license_selection},id,signal);
  expect(api.post).toHaveBeenCalledWith('/seller-workspace/listing-publication',{
    request_id:id,approval_id:id,review_hash:approval.review_hash,render_hash:approval.render_hash,license_selection},{signal});
});
it('refuses a receipt from a different approved render',async()=>{
  api.get.mockResolvedValue({data:{publication_available:true,publication:{...receipt,render_hash:'c'.repeat(64)}}});
  await expect(readPublication(approval,new AbortController().signal)).rejects.toThrow(/verified/);
});
it('rejects a page for a different request and ignores cancelled responses',async()=>{
  api.get.mockResolvedValue({data:{items:[receipt],page:1,has_more:false}});
  await expect(readPublicationPage(0,new AbortController().signal)).rejects.toThrow(/verified/);
  api.get.mockResolvedValue({data:{publication_available:true,publication:receipt}});
  const request=new AbortController();request.abort();await expect(readPublication(approval,request.signal)).rejects.toThrow();
});

it('checks that visibility changes return the same immutable listing',async()=>{
  api.post.mockResolvedValue({data:{...receipt,listing_id:'00000000-0000-4000-8000-000000000002'}});
  await expect(setPublicationVisibility(receipt,false,id,new AbortController().signal)).rejects.toThrow(/verified/);
  api.post.mockResolvedValue({data:{...receipt,status:'unlisted',is_listed:false}});
  expect((await setPublicationVisibility(receipt,false,id,new AbortController().signal)).status).toBe('unlisted');
});

it('publishes a signed preparation through the first-party session client',async()=>{
  useAuthStore.setState({token:'native-session'});
  const post=vi.spyOn(nativeClient,'post').mockResolvedValue({data:receipt});const signal=new AbortController().signal;
  await publishListing(approval,id,signal,id);
  expect(post).toHaveBeenCalledWith('/seller-workspace/listing-publication',{request_id:id,approval_id:id,review_hash:approval.review_hash,render_hash:approval.render_hash,preparation_id:id,csrf:nativeSession().csrf},{signal,headers:nativeSession().headers});
  expect(api.post).not.toHaveBeenCalled();post.mockRestore();
});

it('distinguishes empty or flag-off admission from an uncertain owner read', async () => {
  useAuthStore.setState({token: 'native-session'});
  const get = vi.spyOn(nativeClient, 'get')
    .mockResolvedValueOnce({data: {items: [], cursor: null}})
    .mockRejectedValueOnce({isAxiosError: true, response: {status: 404, data: {detail: {code: 'NOT_FOUND'}}}})
    .mockRejectedValueOnce({isAxiosError: true, response: {status: 503, data: {detail: {code: 'READ_UNCERTAIN'}}}})
    .mockResolvedValueOnce({data: {items: [{listing_id: id}], cursor: null}});
  try {
    const {signal} = new AbortController();
    await expect(hasOwnerListings(signal)).resolves.toBe(false);
    await expect(hasOwnerListings(signal)).resolves.toBe(false);
    await expect(hasOwnerListings(signal)).rejects.toMatchObject({response: {status: 503}});
    await expect(hasOwnerListings(signal)).resolves.toBe(true);
  } finally {
    get.mockRestore();
    useAuthStore.setState({token: null});
  }
});

it('sends the displayed cost acceptance with the publication binding',async()=>{
  api.post.mockResolvedValue({data:receipt});
  const signal=new AbortController().signal;
  await publishListing(approval,id,signal,undefined,{bandwidth_cost_acknowledged:true,disclosure_version:'v1'});
  expect(api.post).toHaveBeenCalledWith('/seller-workspace/listing-publication',{
    request_id:id,approval_id:id,review_hash:approval.review_hash,render_hash:approval.render_hash,
    bandwidth_cost_acknowledged:true,disclosure_version:'v1'},{signal});
});
