// @vitest-environment jsdom
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import SellerPublication from './SellerPublication';
import type {ApprovalReceipt} from '@/api/sellerListingReview';
const api=vi.hoisted(()=>({readPublication:vi.fn(),publishListing:vi.fn()}));
vi.mock('@/api/sellerListingPublication',()=>api);
const share=vi.hoisted(()=>({fetchListingShare:vi.fn(),updateListingShareCaption:vi.fn()}));
vi.mock('@/api/share',()=>share);
const summary=vi.hoisted(()=>({fetchSummaryPreview:vi.fn(),fetchBuyerSummary:vi.fn()}));
vi.mock('@/lib/api',async original=>({...await original<object>(),...summary}));
const approval={id:'approval',review_hash:'a',render_hash:'b'} as ApprovalReceipt;
const publication={title:'Retail',slug:'retail',status:'published',is_listed:true,listing_id:'listing-1'};
const card=()=>screen.queryByRole('region',{name:'Share your live listing'});
afterEach(()=>{cleanup();vi.restoreAllMocks();});
beforeEach(()=>{vi.resetAllMocks();api.readPublication.mockResolvedValue({publication_available:true,publication:null});summary.fetchSummaryPreview.mockRejectedValue(new Error('No summary'));summary.fetchBuyerSummary.mockResolvedValue({at_a_glance:null,license_display:null});});

async function publish(receipt:object,approvalReceipt=approval) {
  render(<SellerPublication approval={approvalReceipt} active rendered/>);
  api.publishListing.mockResolvedValue(receipt);
  fireEvent.click(await screen.findByRole('button',{name:/^Publish/}));
  await screen.findByText(/has been published|published and available/);
}

it('offers sharing once after this view publishes, and keeps Not now through a status refresh',async()=>{
  await publish(publication);
  expect(card()).toBeTruthy();
  expect(share.fetchListingShare).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Not now'}));
  expect(card()).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('link',{name:'View separately attributed current public display: Retail'}));

  api.readPublication.mockResolvedValue({publication_available:true,publication});
  fireEvent.click(screen.getByRole('button',{name:'Refresh publication status'}));
  await waitFor(()=>expect(api.readPublication).toHaveBeenCalledTimes(2));
  await screen.findByText(/published and available/);
  expect(card()).toBeNull();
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
