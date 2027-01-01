// @vitest-environment jsdom
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,describe,it,expect,vi} from 'vitest';
import {AxiosError} from 'axios';
import SavedLicenseStep from './SavedLicenseStep';
import {SellerListingDraftProvider,resetSellerListingDraftOwnerForTests} from './SellerListingDraftStore';
import {AI_USE_MODE_EVALUATION_ONLY,createStandardSelection,LICENSE_HASHES_1_0} from '@/api/listingLicenses';
import {emptyGuidedDraft} from '@/tests/guidedListingFixture';
const mocks=vi.hoisted(()=>({read:vi.fn(),save:vi.fn(),navigate:vi.fn(),dirty:vi.fn(),setLegalCountry:vi.fn(),enabled:true}));
vi.mock('@/api/sellerListingDraft',()=>({readListingDraft:mocks.read,saveListingDraft:mocks.save}));
vi.mock('./GuidedListingFlow',()=>({useListingFlow:()=>({licensesEnabled:mocks.enabled,navigate:mocks.navigate,setLicenceDirty:mocks.dirty,setLegalCountry:mocks.setLegalCountry})}));
vi.mock('@/api/sellerLegalIdentity',async original=>({...await original<typeof import('@/api/sellerLegalIdentity')>(),getSellerLegalIdentity:vi.fn().mockResolvedValue({status:'known',source:'stripe_connect',legal_name:'Synthetic Seller',jurisdiction:'ES',version:1}),refreshSellerLegalIdentity:vi.fn().mockResolvedValue({status:'known',source:'stripe_connect',legal_name:'Synthetic Seller',jurisdiction:'ES',version:1})}));
const selected={...createStandardSelection(),identity_version:1,seller_acceptance:{signer_name:'Sam Seller',signer_title:'Owner',authority_confirmed:true}};
const saved={version:2,updated_at:'2026-10-01T00:00:00Z',content:{...emptyGuidedDraft,license_selection:selected}};
const renderStep=()=>render(<SellerListingDraftProvider enabled sampleCapability={false}><SavedLicenseStep/></SellerListingDraftProvider>);
afterEach(()=>{cleanup();vi.clearAllMocks();});beforeEach(()=>{resetSellerListingDraftOwnerForTests();mocks.enabled=true;mocks.read.mockResolvedValue(saved);mocks.save.mockImplementation(async content=>({...saved,version:3,content}));});
describe('separate saved licence task',()=>{
 it('treats a saved complete choice as confirmed and moves on without another save',async()=>{
  renderStep();await screen.findByText('Legal name on the licence: Synthetic Seller (ES)');expect(screen.queryByRole('button',{name:'Save licence choice'})).toBeNull();
  expect(mocks.setLegalCountry).toHaveBeenCalledWith('ES');
  fireEvent.click(screen.getByRole('button',{name:'Next: Describe and price →'}));await waitFor(()=>expect(mocks.navigate).toHaveBeenCalledWith('listing'));expect(mocks.save).not.toHaveBeenCalled();
 });
 it('saves changed licence details with empty category before Next, showing the reason and staying on failure',async()=>{
  const failure=new AxiosError('refused',undefined,undefined,undefined,{status:409,data:{detail:'The licence choice changed elsewhere. Retry the saved draft.'}} as never);mocks.save.mockRejectedValueOnce(failure).mockImplementationOnce(async content=>({...saved,version:3,content}));
  renderStep();await screen.findByText('Legal name on the licence: Synthetic Seller (ES)');fireEvent.change(screen.getByLabelText('Signer title'),{target:{value:'Director'}});
  fireEvent.click(screen.getByRole('button',{name:'Next: Describe and price →'}));expect(await screen.findByText('The licence choice changed elsewhere. Retry the saved draft.')).toBeTruthy();expect(mocks.navigate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Next: Describe and price →'}));await waitFor(()=>expect(mocks.navigate).toHaveBeenCalledWith('listing'));expect(mocks.save.mock.calls[1][0].category).toBe('');expect(mocks.save.mock.calls[1][0].license_selection.seller_acceptance.signer_title).toBe('Director');expect(screen.queryByRole('button',{name:'Save licence choice'})).toBeNull();
 });
 it('explains unavailable drafts with the real provider, offers a next step and never saves',async()=>{
  render(<SellerListingDraftProvider enabled={false} sampleCapability={false}><SavedLicenseStep/></SellerListingDraftProvider>);
  expect(await screen.findByText(/Saved drafts are unavailable/)).toBeTruthy();expect(screen.queryByText(/Loading your saved licence/)).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'Continue to Describe and price →'}));expect(mocks.navigate).toHaveBeenCalledWith('listing');expect(mocks.read).not.toHaveBeenCalled();expect(mocks.save).not.toHaveBeenCalled();
 });
 it('skips selection when the existing licence capability is off',async()=>{
  mocks.enabled=false;renderStep();expect(screen.queryByText('How can buyers use this data?')).toBeNull();fireEvent.click(screen.getByRole('button',{name:'Next: Describe and price →'}));expect(mocks.navigate).toHaveBeenCalledWith('listing');await waitFor(()=>expect(mocks.read).toHaveBeenCalled());
 });
});

it('loads a stored 1.0 choice but requires explicit re-selection and authority before saving a new acceptance', async () => {
 const old = {...selected, version:'1.0', covenant_version:'1.0',
   license_sha256:LICENSE_HASHES_1_0.standard.true, covenant_sha256:LICENSE_HASHES_1_0.covenant};
 mocks.read.mockResolvedValue({...saved,content:{...saved.content,license_selection:old}});
 renderStep();
 await screen.findByText('Legal name on the licence: Synthetic Seller (ES)');
 expect((screen.getByLabelText('Confirm covenant and authority') as HTMLInputElement).disabled).toBe(true);
 expect((screen.getByRole('button',{name:'Next: Describe and price →'}) as HTMLButtonElement).disabled).toBe(true);
 expect(mocks.save).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button',{name:'Re-select at current version'}));
 expect((screen.getByRole('button',{name:'Save licence choice'}) as HTMLButtonElement).disabled).toBe(true);
 fireEvent.click(screen.getByLabelText('Confirm covenant and authority'));
 fireEvent.click(screen.getByRole('button',{name:'Save licence choice'}));
 await waitFor(()=>expect(mocks.save).toHaveBeenCalledOnce());
 expect(mocks.save.mock.calls[0][0].license_selection).toMatchObject({version:'1.1',covenant_version:'1.1',seller_acceptance:{authority_confirmed:true}});
 expect(old).toMatchObject({version:'1.0',covenant_version:'1.0'});
});


it('keeps a stale evaluation-only draft intact when the server omits the capability', async () => {
  const evaluationOnly = {...selected, ...createStandardSelection(false, AI_USE_MODE_EVALUATION_ONLY),
    identity_version: 1, seller_acceptance: selected.seller_acceptance};
  mocks.read.mockResolvedValue({...saved, content: {...saved.content, license_selection: evaluationOnly}});
  renderStep();
  await screen.findByText(/LICENSE_SELECTION_INVALID/);
  expect(screen.queryByRole('checkbox', {name: 'Allow AI/ML training'})).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>('button', {name: 'Next: Describe and price →'}).disabled).toBe(true);
  expect(mocks.save).not.toHaveBeenCalled();
  expect(mocks.navigate).not.toHaveBeenCalled();
  expect(evaluationOnly.ai_use_mode).toBe(AI_USE_MODE_EVALUATION_ONLY);
});
