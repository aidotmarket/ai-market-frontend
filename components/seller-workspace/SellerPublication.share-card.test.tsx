// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import SellerPublication from './SellerPublication';
import type {ApprovalReceipt} from '@/api/sellerListingReview';
import type {User} from '@/types';
import {useAuthStore} from '@/store/auth';
import {promoteShare} from '@/tests/fixtures/promote';
const api=vi.hoisted(()=>({readPublication:vi.fn(),publishListing:vi.fn()}));
vi.mock('@/api/sellerListingPublication',()=>api);
const share=vi.hoisted(()=>({fetchListingShare:vi.fn(),updateListingShareCaption:vi.fn()}));
vi.mock('@/api/share',()=>share);
const summary=vi.hoisted(()=>({fetchSummaryPreview:vi.fn(),fetchBuyerSummary:vi.fn()}));
vi.mock('@/lib/api',async original=>({...await original<object>(),...summary}));
const approval={id:'approval',review_hash:'a',render_hash:'b'} as ApprovalReceipt;
const publication={title:'Retail',slug:'retail',status:'published',is_listed:true,listing_id:'listing-1'};
const card=()=>screen.queryByRole('region',{name:'Share your live listing'});
afterEach(()=>{cleanup();vi.restoreAllMocks();useAuthStore.setState({user:null,token:null});});
beforeEach(()=>{vi.resetAllMocks();useAuthStore.setState({user:{id:'first-owner'} as User,token:'first-token'});share.fetchListingShare.mockResolvedValue(promoteShare());api.readPublication.mockResolvedValue({publication_available:true,publication:null});summary.fetchSummaryPreview.mockRejectedValue(new Error('No summary'));summary.fetchBuyerSummary.mockResolvedValue({at_a_glance:null,license_display:null});});

async function publish(receipt:object,approvalReceipt=approval) {
  render(<SellerPublication approval={approvalReceipt} active rendered/>);
  api.publishListing.mockResolvedValue(receipt);
  fireEvent.click(await screen.findByRole('button',{name:/^Publish/}));
  await screen.findByText(/has been published|published and available/);
}

it('offers sharing once after this view publishes, and keeps Not now through a status refresh',async()=>{
  await publish(publication);
  expect(card()).toBeTruthy();
  // The card loads the share data as it appears, so the first click is warm.
  await waitFor(()=>expect(share.fetchListingShare).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole('button',{name:'Not now'}));
  expect(card()).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('link',{name:'View separately attributed current public display: Retail'}));

  api.readPublication.mockResolvedValue({publication_available:true,publication});
  fireEvent.click(screen.getByRole('button',{name:'Refresh publication status'}));
  await waitFor(()=>expect(api.readPublication).toHaveBeenCalledTimes(2));
  await screen.findByText(/published and available/);
  expect(card()).toBeNull();
});

it('removes the card when another account signs in',async()=>{
  await publish(publication);
  expect(card()).toBeTruthy();
  await act(async()=>useAuthStore.setState({user:{id:'second-owner'} as User,token:'second-token'}));
  expect(card()).toBeNull();
});

it('hides the card when sharing turns out to be unavailable',async()=>{
  share.fetchListingShare.mockResolvedValue(promoteShare(false));
  await publish(publication);
  await waitFor(()=>expect(card()).toBeNull());
  expect(screen.queryByText("Sharing isn't available yet.")).toBeNull();
  expect(screen.queryByRole('heading',{name:'Your listing is live. Share it on X or LinkedIn.'})).toBeNull();
  expect(screen.getByText('Your listing is published and available in the marketplace.')).toBeTruthy();
});

it('does not offer sharing for a publication restored on load, as after a reload',async()=>{
  api.readPublication.mockResolvedValue({publication_available:true,publication});
  render(<SellerPublication approval={approval} active rendered/>);
  await screen.findByText(/published and available/);
  expect(card()).toBeNull();
});

it('does not offer sharing for a hidden listing',async()=>{
  await publish({...publication,is_listed:false});
  expect(card()).toBeNull();
});

it('does not offer sharing after a sample amendment',async()=>{
  const amendment={...approval,sample_amendment:{}} as unknown as ApprovalReceipt;
  render(<SellerPublication approval={amendment} active rendered standalone onPublished={vi.fn()}/>);
  api.publishListing.mockResolvedValue(publication);
  const button=await screen.findByRole('button',{name:'Publish sample change'});
  await waitFor(()=>expect((button as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(button);
  await waitFor(()=>expect(api.publishListing).toHaveBeenCalledOnce());
  await screen.findByText(/published and available/);
  expect(card()).toBeNull();
});
