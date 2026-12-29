// @vitest-environment jsdom
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import SellerPublication from './SellerPublication';
import type {ApprovalReceipt} from '@/api/sellerListingReview';
import {useAuthStore} from '@/store/auth';
import type {User} from '@/types';

const api=vi.hoisted(()=>({readPublication:vi.fn(),publishListing:vi.fn()}));
const legal=vi.hoisted(()=>({getTermsAcceptanceStatus:vi.fn()}));
vi.mock('@/api/sellerListingPublication',()=>api);
vi.mock('@/api/legal',()=>legal);
vi.mock('./GuidedListingFlow',async original=>({...await original<typeof import('./GuidedListingFlow')>(),useListingFlow:()=>null}));
vi.mock('@/components/listings/SellerAtAGlance',()=>({default:()=>null}));

const LINE='The Terms you accepted also cover this change.';
const first={id:'approval',review_hash:'a',render_hash:'b'} as ApprovalReceipt;
const newVersion={...first,base_listing_version_id:'22222222-2222-4222-8222-222222222222',authority_version_id:'33333333-3333-4333-8333-333333333333'} as ApprovalReceipt;
const sampleChange={...first,sample_amendment:{purpose:'sample_amendment'}} as unknown as ApprovalReceipt;
const publication={title:'Retail',slug:'retail',status:'published',is_listed:true};
const seller={id:'seller-1',email:'s@example.test'} as User;
const orgSeller={...seller,org_id:'org-1'} as User;
const lineShown=()=>screen.queryByText((_,element)=>element?.tagName==='P'&&element.textContent===LINE);

beforeEach(()=>{
  vi.resetAllMocks();
  api.readPublication.mockResolvedValue({publication_available:true,publication:null});
  api.publishListing.mockResolvedValue(publication);
});
afterEach(()=>{cleanup();useAuthStore.setState({user:null});});

it.each([
  ['a new version, individual acceptance',newVersion,'Publish this listing',seller,{individual:true,organization:false}],
  ['a sample change, organization acceptance',sampleChange,'Publish sample change',orgSeller,{individual:false,organization:true}],
] as const)('shows the line under the publish button for %s, and publishing works',async(_name,approval,button,user,accepted)=>{
  useAuthStore.setState({user});
  legal.getTermsAcceptanceStatus.mockImplementation(async({scope}:{scope:'individual'|'organization'})=>({accepted:accepted[scope]}));
  render(<SellerPublication approval={approval} active rendered/>);
  const link=await screen.findByRole('link',{name:'Terms'});
  expect(link.getAttribute('href')).toBe('/legal/terms');
  expect(link.getAttribute('target')).toBe('_blank');
  const publish=screen.getByRole('button',{name:button});
  expect(publish.nextElementSibling).toBe(lineShown());
  fireEvent.click(publish);
  await screen.findByText(/published and available/);
  expect(api.publishListing).toHaveBeenCalledOnce();
});

it.each([
  ['no acceptance',false],
  ['a failed check',new Error('down')],
] as const)('shows nothing for a change with %s, and publishing works',async(_name,result)=>{
  useAuthStore.setState({user:orgSeller});
  legal.getTermsAcceptanceStatus.mockImplementation(async()=>{if(result instanceof Error)throw result;return {accepted:result};});
  render(<SellerPublication approval={newVersion} active rendered/>);
  const publish=await screen.findByRole('button',{name:'Publish this listing'});
  await waitFor(()=>expect(legal.getTermsAcceptanceStatus).toHaveBeenCalledTimes(2));
  expect(lineShown()).toBeNull();
  fireEvent.click(publish);
  await screen.findByText(/published and available/);
  expect(lineShown()).toBeNull();
});

it('shows nothing on a first publication, which keeps its own Terms step, and publishing works',async()=>{
  useAuthStore.setState({user:seller});
  legal.getTermsAcceptanceStatus.mockResolvedValue({accepted:true});
  render(<SellerPublication approval={first} active rendered/>);
  fireEvent.click(await screen.findByRole('button',{name:'Publish this listing'}));
  await screen.findByText(/published and available/);
  expect(lineShown()).toBeNull();
  expect(legal.getTermsAcceptanceStatus).not.toHaveBeenCalled();
});
