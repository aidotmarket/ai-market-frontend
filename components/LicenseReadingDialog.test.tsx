// @vitest-environment jsdom
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,describe,it,expect,vi} from 'vitest';
import LicenseReadingDialog from './LicenseReadingDialog';
const get=vi.hoisted(()=>vi.fn());vi.mock('@/api/client',()=>({api:{get}}));
afterEach(()=>{cleanup();vi.clearAllMocks();});
describe('shared licence reading dialog',()=>{
 it('labels the dialog, traps keyboard and programmatic focus, closes on Esc and restores focus',()=>{
  const opened=vi.fn();render(<><button>Outside</button><LicenseReadingDialog label="Read licence" href="/licenses/standard/1.0/no-ai-training" text="Exact full text" onOpen={opened}/></>);
  const trigger=screen.getByRole('button',{name:'Read licence'});trigger.focus();fireEvent.click(trigger);
  expect(screen.getByRole('dialog',{name:'Read licence'}).getAttribute('aria-modal')).toBe('true');expect(opened).toHaveBeenCalledOnce();
  const content=screen.getByRole('region',{name:'Read licence'});
  const close=screen.getByRole('button',{name:'Close'});const link=screen.getByRole('link',{name:'Open in new tab'});
  expect(document.activeElement).toBe(content);expect(link.getAttribute('href')).toBe('/licenses/standard/1.0/no-ai-training');
  close.focus();
  fireEvent.keyDown(document,{key:'Tab',shiftKey:true});expect(document.activeElement).toBe(link);
  fireEvent.keyDown(document,{key:'Tab'});expect(document.activeElement).toBe(close);
  screen.getByRole('button',{name:'Outside'}).focus();expect(document.activeElement).toBe(content);
  expect(screen.getByText('Exact full text')).toBeTruthy();fireEvent.keyDown(document,{key:'Escape'});
  expect(screen.queryByRole('dialog')).toBeNull();expect(document.activeElement).toBe(trigger);expect(document.body.style.overflow).toBe('');
 });
 it('keeps background siblings non-inert while locking scroll, trapping focus and exposing a labelled scrollable region',()=>{
  const multi='1. Licence grant\nThe licensor grants a licence.\n\n2. Restrictions\nNo AI training.\n\n3. Termination\nEnds on breach.';
  render(<><button>Outside</button><LicenseReadingDialog label="Read licence" text={multi}/></>);
  fireEvent.click(screen.getByRole('button',{name:'Read licence'}));
  const dialog=screen.getByRole('dialog',{name:'Read licence'});
  expect(dialog.getAttribute('aria-modal')).toBe('true');expect(dialog.getAttribute('aria-label')).toBe('Read licence');
  expect(document.body.style.overflow).toBe('hidden');
  const backdrop=dialog.parentElement;
  const siblings=Array.from(document.body.children).filter((e):e is HTMLElement=>e instanceof HTMLElement&&e!==backdrop);
  expect(siblings.length).toBeGreaterThan(0);
  siblings.forEach(e=>{expect(e.inert).toBeFalsy();expect(e.hasAttribute('inert')).toBe(false);});
  const region=screen.getByRole('region',{name:'Read licence'});
  expect(region.getAttribute('aria-label')).toBe('Read licence');
  ['flex-1','min-h-0','overflow-y-auto'].forEach(c=>expect(region.classList.contains(c)).toBe(true));
  expect(region.textContent).toContain('3. Termination');
  screen.getByRole('button',{name:'Outside'}).focus();expect(document.activeElement).toBe(region);
 });
 it('loads the selected stock document and keeps an external reading link on failure',async()=>{
  get.mockResolvedValueOnce({data:{full_text:'Full covenant'}}).mockRejectedValueOnce(new Error('offline'));
  render(<LicenseReadingDialog label="Read covenant" href="/licenses/marketplace-listing/1.0"/>);
  fireEvent.click(screen.getByRole('button',{name:'Read covenant'}));expect(await screen.findByText('Full covenant')).toBeTruthy();
  expect(get).toHaveBeenCalledWith('/licenses/marketplace-listing/1.0?format=json',expect.objectContaining({signal:expect.any(AbortSignal)}));
  fireEvent.keyDown(document,{key:'Escape'});fireEvent.click(screen.getByRole('button',{name:'Read covenant'}));
  await waitFor(()=>expect(screen.getByRole('alert').textContent).toContain('could not be loaded'));expect(screen.getByRole('link',{name:'Open in new tab'})).toBeTruthy();
 });
});
