// @vitest-environment jsdom
import {cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import SellerPublication from './SellerPublication';
import type {ApprovalReceipt} from '@/api/sellerListingReview';

const api=vi.hoisted(()=>({readPublication:vi.fn(),publishListing:vi.fn()}));
vi.mock('@/api/sellerListingPublication',()=>api);
const guided=vi.hoisted(()=>({flow:null as null|Record<string,unknown>}));
vi.mock('./GuidedListingFlow',async original=>({...await original<typeof import('./GuidedListingFlow')>(),useListingFlow:()=>guided.flow}));
vi.mock('@/components/listings/SellerAtAGlance',()=>({default:()=>null}));
vi.mock('./SellerPreparation',async()=>{
  const {useEffect}=await import('react');
  return {default:({onLoaded,publicationBlocked}:{onLoaded:(loaded:boolean)=>void;publicationBlocked:boolean})=>{
    useEffect(()=>onLoaded(true),[onLoaded]);
    return <p data-testid="preparation">{publicationBlocked?'preparation blocked':'preparation open'}</p>;
  }};
});

const approval={id:'approval',review_hash:'a',render_hash:'b'} as ApprovalReceipt;
const publication={title:'Retail',slug:'retail',status:'published',is_listed:true};
const required={isAxiosError:true,response:{status:403,data:{detail:{code:'TERMS_ACCEPTANCE_REQUIRED',terms_url:'https://evil.test/t',
  acceptance_url:'https://evil.test/a',web_path:'https://evil.test/legal/terms/accept?context=seller'}}}};
const unavailable={isAxiosError:true,response:{status:503,data:{detail:{code:'TERMS_CHECK_UNAVAILABLE',retryable:true}}}};
const REQUIRED_TEXT='Accept the current Terms to publish this listing. Your draft is saved.';
const UNAVAILABLE_TEXT="We couldn't check your Terms acceptance. Your draft is saved. Try again.";

beforeEach(()=>{
  vi.resetAllMocks();guided.flow=null;
  api.readPublication.mockResolvedValue({publication_available:true,publication:null});
  window.history.replaceState(null,'','/dashboard/seller-workspace?draft_id=11111111-1111-4111-8111-111111111111');
});
afterEach(()=>{cleanup();window.history.replaceState(null,'','/');});

async function publishWith(error:unknown){
  api.publishListing.mockRejectedValueOnce(error);
  render(<SellerPublication approval={approval} active rendered/>);
  fireEvent.click(await screen.findByRole('button',{name:'Publish this listing'}));
}

it('asks a standalone seller to accept Terms and returns to the same address',async()=>{
  await publishWith(required);
  const alert=(await screen.findByText(REQUIRED_TEXT)).closest('[role="alert"]') as HTMLElement;
  const link=within(alert).getByRole('link',{name:'Review and accept Terms'});
  expect(link.getAttribute('href')).toBe('/legal/terms/accept?context=seller&redirect=%2Fdashboard%2Fseller-workspace%3Fdraft_id%3D11111111-1111-4111-8111-111111111111');
  expect(document.body.innerHTML).not.toContain('evil.test');
  // Nothing was published: the publish action stays available, not stale or unresolved.
  expect((screen.getByRole('button',{name:'Publish this listing'}) as HTMLButtonElement).disabled).toBe(false);
  expect(screen.queryByText(/Publication could not be confirmed/)).toBeNull();
});

it('returns a guided-flow seller to the publish step',async()=>{
  const published=vi.fn();
  guided.flow={publication:{publication_available:true,publication:null},publicationError:'',evaluationOnlyEnabled:false,published,refreshPublication:vi.fn()};
  await publishWith(required);
  const link=await screen.findByRole('link',{name:'Review and accept Terms'});
  expect(link.getAttribute('href')).toBe('/legal/terms/accept?context=seller&redirect=%2Fdashboard%2Fseller-workspace%3Fview%3Dpublish');
  expect(published).not.toHaveBeenCalled();
});

it('retries the same publication after the Terms check was unavailable',async()=>{
  api.publishListing.mockRejectedValueOnce(unavailable).mockResolvedValueOnce(publication);
  render(<SellerPublication approval={approval} active rendered/>);
  fireEvent.click(await screen.findByRole('button',{name:'Publish this listing'}));
  const alert=(await screen.findByText(UNAVAILABLE_TEXT)).closest('[role="alert"]') as HTMLElement;
  expect(within(alert).queryByRole('link')).toBeNull();
  fireEvent.click(within(alert).getByRole('button',{name:'Try again'}));
  await screen.findByText(/published and available/);
  expect(api.publishListing).toHaveBeenCalledTimes(2);
  expect(api.publishListing.mock.calls[0][1]).toBe(api.publishListing.mock.calls[1][1]);
  expect(screen.queryByText(UNAVAILABLE_TEXT)).toBeNull();
});

it('accepts Terms after a refusal and publishes on return',async()=>{
  await publishWith(required);
  await screen.findByText(REQUIRED_TEXT);
  cleanup();
  api.publishListing.mockResolvedValueOnce(publication);
  render(<SellerPublication approval={approval} active rendered/>);
  fireEvent.click(await screen.findByRole('button',{name:'Publish this listing'}));
  await screen.findByText(/published and available/);
  expect(screen.queryByText(REQUIRED_TEXT)).toBeNull();
});

it.each([
  ['another 403',{isAxiosError:true,response:{status:403,data:{detail:'Sign in as the seller to publish this listing'}}},'Publication could not be confirmed'],
  ['the Terms code on a 401',{isAxiosError:true,response:{status:401,data:{detail:{code:'TERMS_ACCEPTANCE_REQUIRED'}}}},null],
  ['another 503',{isAxiosError:true,response:{status:503,data:{detail:'Publication could not be confirmed. Retry this same approved review.'}}},'Publication could not be confirmed'],
  ['the outage code on a 500',{isAxiosError:true,response:{status:500,data:{detail:{code:'TERMS_CHECK_UNAVAILABLE'}}}},'Publication could not be confirmed'],
])('keeps existing handling for %s',async(_name,error,existing)=>{
  await publishWith(error);
  await waitFor(()=>expect(api.publishListing).toHaveBeenCalledOnce());
  if (existing) expect((await screen.findByRole('alert')).textContent).toContain(existing);
  expect(screen.queryByText(/Terms acceptance|Accept the current Terms/)).toBeNull();
  expect(screen.queryByRole('link',{name:'Review and accept Terms'})).toBeNull();
});

it('keeps the Terms notice and focus on its disabled retry while the retry runs',async()=>{
  let settle:(value:unknown)=>void=()=>{};
  api.publishListing.mockRejectedValueOnce(unavailable).mockReturnValueOnce(new Promise(resolve=>{settle=resolve;}));
  render(<SellerPublication approval={approval} active rendered/>);
  fireEvent.click(await screen.findByRole('button',{name:'Publish this listing'}));
  const alert=(await screen.findByText(UNAVAILABLE_TEXT)).closest('[role="alert"]') as HTMLElement;
  const retry=within(alert).getByRole('button',{name:'Try again'}) as HTMLButtonElement;
  retry.focus();
  fireEvent.click(retry);
  await waitFor(()=>expect(api.publishListing).toHaveBeenCalledTimes(2));
  expect(retry.isConnected).toBe(true);
  expect(retry.disabled).toBe(true);
  expect(document.activeElement).toBe(retry);
  settle(publication);
  await screen.findByText(/published and available/);
  expect(screen.queryByText(UNAVAILABLE_TEXT)).toBeNull();
});

const draftApproval={...approval,draft_id:'11111111-1111-4111-8111-111111111111'} as ApprovalReceipt;

it('reopens preparation after a Terms refusal on a first attempt',async()=>{
  api.publishListing.mockRejectedValueOnce(unavailable);
  render(<SellerPublication approval={draftApproval} active rendered/>);
  fireEvent.click(await screen.findByRole('button',{name:'Publish this listing'}));
  await screen.findByText(UNAVAILABLE_TEXT);
  expect(screen.getByTestId('preparation').textContent).toBe('preparation open');
});

it('keeps an earlier uncertain attempt unresolved through a later Terms refusal',async()=>{
  api.publishListing.mockRejectedValueOnce({isAxiosError:true,response:{status:500,data:{}}}).mockRejectedValueOnce(unavailable);
  render(<SellerPublication approval={draftApproval} active rendered/>);
  fireEvent.click(await screen.findByRole('button',{name:'Publish this listing'}));
  expect((await screen.findByRole('alert')).textContent).toContain('Publication could not be confirmed');
  expect(screen.getByTestId('preparation').textContent).toBe('preparation blocked');
  fireEvent.click(screen.getByRole('button',{name:'Publish this listing'}));
  await screen.findByText(UNAVAILABLE_TEXT);
  expect(api.publishListing).toHaveBeenCalledTimes(2);
  expect(screen.getByTestId('preparation').textContent).toBe('preparation blocked');
});
