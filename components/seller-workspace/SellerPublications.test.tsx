// @vitest-environment jsdom
import {cleanup,fireEvent,render,screen,within} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {AxiosError} from 'axios';
import SellerPublications from './SellerPublications';
import {fetchSummaryPreview} from '@/lib/api';
import {readListingDocuments} from '@/api/listingDocuments';
import {fetchListingShare} from '@/api/share';
import {documentsFixture} from '@/tests/listingDocumentsFixture';
import {promoteShare} from '@/tests/fixtures/promote';
vi.mock('@/api/listingDocuments',()=>({readListingDocuments:vi.fn()}));
vi.mock('@/api/share',()=>({fetchListingShare:vi.fn(),updateListingShareCaption:vi.fn()}));
import {preview} from '@/tests/summaryFixture';
vi.mock('@/lib/api',()=>({fetchSummaryPreview:vi.fn()}));
const api=vi.hoisted(()=>({readPublicationPage:vi.fn(),setPublicationVisibility:vi.fn(),stageSampleAmendment:vi.fn()}));vi.mock('@/api/sellerListingPublication',()=>api);
afterEach(()=>{cleanup();sessionStorage.clear();vi.unstubAllEnvs();});beforeEach(()=>vi.resetAllMocks());

const publishedListing = {
  id: 'publication-receipt', listing_id: 'marketplace-listing', listing_version_id: 'listing-version',
  title: 'Published dataset', slug: 'published-dataset', status: 'published', is_listed: true,
  published_at: '2026-09-08T00:00:00Z',
};
const shareResponse = {
  ...promoteShare(), listing_id: publishedListing.listing_id,
};

it('opens sharing by marketplace listing ID only for published, listed rows', async () => {
  api.readPublicationPage.mockResolvedValue({page:0,has_more:false,items:[
    publishedListing,
    {...publishedListing, id:'paused', listing_id:'paused-listing', title:'Paused dataset', status:'unlisted', is_listed:false},
    {...publishedListing, id:'draft', listing_id:'draft-listing', title:'Draft dataset', status:'draft', is_listed:false},
    {...publishedListing, id:'hidden', listing_id:'hidden-listing', title:'Unlisted dataset', is_listed:false},
  ]});
  vi.mocked(fetchListingShare).mockResolvedValue(shareResponse);

  render(<SellerPublications active enabled />);

  const [published, paused, draft, hidden] = await screen.findAllByRole('listitem');
  expect(within(paused).queryByRole('button', {name:'More channels / Edit caption'})).toBeNull();
  expect(within(draft).queryByRole('button', {name:'More channels / Edit caption'})).toBeNull();
  expect(within(hidden).queryByRole('button', {name:'More channels / Edit caption'})).toBeNull();
  expect(within(paused).queryByRole('button', {name:'Share on X'})).toBeNull();
  expect(within(published).getByRole('button', {name:'Share on LinkedIn'})).toBeTruthy();
  expect(fetchListingShare).not.toHaveBeenCalled();
  fireEvent.click(within(published).getByRole('button', {name:'More channels / Edit caption'}));

  expect(await within(published).findByRole('button', {name:'Share kit'})).toBeTruthy();
  expect(fetchListingShare).toHaveBeenCalledExactlyOnceWith(publishedListing.listing_id, undefined);
});

it('keeps sharing unavailable across a Workspace refresh with one request', async () => {
  api.readPublicationPage.mockResolvedValue({page:0,has_more:false,items:[publishedListing]});
  vi.mocked(fetchListingShare).mockResolvedValue({...shareResponse, promote:null});

  render(<SellerPublications active enabled />);
  fireEvent.click(await screen.findByRole('button', {name:'More channels / Edit caption'}));

  const unavailable = await screen.findByText("Sharing isn't available yet.");
  fireEvent.click(screen.getByRole('button', {name:'Refresh listings'}));
  expect(await screen.findByText("Sharing isn't available yet.")).not.toBe(unavailable);
  expect(screen.queryByRole('button', {name:'More channels / Edit caption'})).toBeNull();
  expect(fetchListingShare).toHaveBeenCalledTimes(1);
});

it('removes open sharing controls when the seller pauses a listing', async () => {
  api.readPublicationPage.mockResolvedValue({page:0,has_more:false,items:[publishedListing]});
  api.setPublicationVisibility.mockResolvedValue({...publishedListing,status:'unlisted',is_listed:false});
  vi.mocked(fetchListingShare).mockResolvedValue(shareResponse);

  render(<SellerPublications active enabled />);
  fireEvent.click(await screen.findByRole('button', {name:'More channels / Edit caption'}));
  await screen.findByRole('heading', {name:'Promote your listing'});

  fireEvent.click(screen.getByRole('button', {name:'Pause new sales'}));

  await screen.findByRole('button', {name:'Resume sales'});
  expect(api.setPublicationVisibility).toHaveBeenCalledWith(publishedListing,false,expect.any(String),expect.any(AbortSignal));
  expect(screen.queryByRole('button', {name:/share/i})).toBeNull();
  expect(screen.queryByRole('heading', {name:'Promote your listing'})).toBeNull();
  expect(fetchListingShare).toHaveBeenCalledTimes(1);
});

it.each(['UTC','Europe/Madrid','America/Los_Angeles'])('shows UTC publication dates near midnight in %s',async(timeZone)=>{
  vi.stubEnv('TZ',timeZone);
  api.readPublicationPage.mockResolvedValue({page:0,has_more:false,items:[
    {id:'late',title:'Late UTC',slug:'late',status:'published',is_listed:true,published_at:'2026-09-27T23:30:00Z'},
    {id:'early',title:'Early UTC',slug:'early',status:'published',is_listed:true,published_at:'2026-09-28T00:30:00Z'},
  ]});
  render(<SellerPublications active enabled/>);
  expect(await screen.findByText('Published Sep 27, 2026')).toBeTruthy();
  expect(screen.getByText('Published Sep 28, 2026')).toBeTruthy();
});
it('loads only when opened and pages through saved publications',async()=>{
  api.readPublicationPage.mockResolvedValueOnce({page:0,has_more:true,items:[{id:'one',title:'Retail',slug:'retail',status:'published',is_listed:true,published_at:'2026-09-08T00:00:00Z'}]})
    .mockResolvedValueOnce({page:1,has_more:false,items:[]});
  const view=render(<SellerPublications active={false} enabled/>);expect(api.readPublicationPage).not.toHaveBeenCalled();
  view.rerender(<SellerPublications active enabled/>);await screen.findByText('Retail');
  expect(screen.getByText('Published')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Next page'}));await screen.findByText(/No Workspace listings on this page/);
  expect(api.readPublicationPage.mock.calls[1][0]).toBe(1);
  expect((screen.getByRole('button',{name:'Next page'}) as HTMLButtonElement).disabled).toBe(true);
});
it('does not claim an empty list when the server cannot be reached',async()=>{
  api.readPublicationPage.mockRejectedValue(new Error('network'));render(<SellerPublications active enabled/>);
  await screen.findByRole('alert');expect(screen.queryByText(/No Workspace listings/)).toBeNull();
});

it('fetches a summary only after its details opens',async()=>{
  api.readPublicationPage.mockResolvedValue({page:0,has_more:false,items:[{id:'one',listing_id:'listing',title:'Retail',slug:'retail',status:'published',is_listed:true,published_at:'2026-09-08T00:00:00Z'}]});
  vi.mocked(fetchSummaryPreview).mockResolvedValue(preview);
  render(<SellerPublications active enabled/>);
  const label=await screen.findByText('Review At a glance');
  expect(fetchSummaryPreview).not.toHaveBeenCalled();
  const details=label.closest('details')!;
  details.open=true; fireEvent(details,new Event('toggle'));
  await screen.findByRole('button',{name:'Approve At a glance'});
  expect(fetchSummaryPreview).toHaveBeenCalledTimes(1);
  details.open=false; fireEvent(details,new Event('toggle'));
  expect(screen.queryByRole('region',{name:'Review At a glance'})).toBeNull();
});


it('fetches documents on first open and preserves unsaved edits across collapse and reopen', async()=>{
  api.readPublicationPage.mockResolvedValue({page:0,has_more:false,items:[{id:'one',listing_id:'listing',title:'Retail',slug:'retail',status:'published',is_listed:true,published_at:'2026-09-08T00:00:00Z'}]});
  vi.mocked(readListingDocuments).mockResolvedValue(documentsFixture());
  render(<SellerPublications active enabled/>);
  const label=await screen.findByText('Manage documents');
  expect(readListingDocuments).not.toHaveBeenCalled();
  const details=label.closest('details')!;
  details.open=true; fireEvent(details,new Event('toggle'));
  await screen.findByRole('region',{name:'Technical documentation'});
  expect(readListingDocuments).toHaveBeenCalledTimes(1);
  const body=screen.getByRole('textbox',{name:'Technical document'}) as HTMLTextAreaElement;
  const pdfTitle=screen.getByRole('textbox',{name:'Data sheet title'}) as HTMLInputElement;
  fireEvent.change(body,{target:{value:'Unsaved technical documentation'}});
  fireEvent.change(pdfTitle,{target:{value:'Unsaved PDF title'}});
  details.open=false; fireEvent(details,new Event('toggle'));
  expect(body.isConnected).toBe(true);
  expect(pdfTitle.isConnected).toBe(true);
  details.open=true; fireEvent(details,new Event('toggle'));
  expect(screen.getByRole('textbox',{name:'Technical document'})).toBe(body);
  expect(body.value).toBe('Unsaved technical documentation');
  expect(screen.getByRole('textbox',{name:'Data sheet title'})).toBe(pdfTitle);
  expect(pdfTitle.value).toBe('Unsaved PDF title');
  expect(readListingDocuments).toHaveBeenCalledTimes(1);
});


it('opens an explicit amendment for a paused listing only when the backend capability is on', async () => {
  const paused = {id:'one',listing_id:'listing',listing_version_id:'version',title:'Retail',
    slug:'retail',status:'unlisted',is_listed:false,published_at:'2026-09-08T00:00:00Z'};
  api.readPublicationPage.mockResolvedValue({page:0,has_more:false,items:[paused]});
  api.stageSampleAmendment.mockResolvedValue({draft_id:'sample-draft'});
  const onAmendment = vi.fn();
  const view = render(<SellerPublications active enabled onAmendment={onAmendment} />);
  await screen.findByText('Retail');
  expect(screen.queryByRole('button', {name:'Change free sample'})).toBeNull();
  view.rerender(<SellerPublications active enabled sampleAmendmentsAvailable onAmendment={onAmendment} />);
  fireEvent.click(screen.getByRole('button', {name:'Change free sample'}));
  await screen.findByRole('button', {name:'Change free sample'});
  expect(api.stageSampleAmendment).toHaveBeenCalledWith(paused, expect.any(String), expect.any(AbortSignal));
  expect(onAmendment).toHaveBeenCalledWith('sample-draft');
});

it.each(['STALE_BASE_VERSION', 'DRAFT_EXPIRED'])('reuses an uncertain stage through reload and replaces a definitively refused request (%s)', async code => {
  api.readPublicationPage.mockResolvedValue({page:0,has_more:false,items:[publishedListing]});
  api.stageSampleAmendment.mockRejectedValueOnce(new AxiosError('Lost response', 'ERR_NETWORK'))
    .mockRejectedValueOnce(new AxiosError(code, undefined, undefined, undefined, {status:409,data:{detail:code}} as never))
    .mockResolvedValueOnce({draft_id:'fresh-draft'});
  const onAmendment = vi.fn();
  const open = () => render(<SellerPublications active enabled sampleAmendmentsAvailable onAmendment={onAmendment} />);
  const stage = async () => fireEvent.click(await screen.findByRole('button', {name:'Change free sample'}));
  const first = open();
  await stage();
  await screen.findByRole('alert');
  const originalId = api.stageSampleAmendment.mock.calls[0][1];
  first.unmount();
  const second = open();
  await stage();
  await screen.findByRole('alert');
  expect(api.stageSampleAmendment.mock.calls[1][1]).toBe(originalId);
  second.unmount();
  open();
  await stage();
  await screen.findByRole('button', {name:'Change free sample'});
  expect(api.stageSampleAmendment.mock.calls[2][0].listing_version_id).toBe(publishedListing.listing_version_id);
  expect(api.stageSampleAmendment.mock.calls[2][1]).not.toBe(originalId);
  expect(onAmendment).toHaveBeenCalledExactlyOnceWith('fresh-draft');
});
