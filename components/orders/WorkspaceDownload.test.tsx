// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
const stream=vi.hoisted(() => vi.fn());
const fileGrant=vi.hoisted(() => vi.fn());
const post=vi.hoisted(() => vi.fn());
vi.mock('@/api/client',() => ({api:{post}}));
vi.mock('@/api/sellerWorkspaceDownload',async importOriginal => ({...await importOriginal<object>(),requestWorkspaceFile:fileGrant}));
vi.mock('./workspaceDownloadStream',async importOriginal => ({...await importOriginal<object>(),streamWorkspaceDownload:stream}));
import WorkspaceDownload from './WorkspaceDownload';
import * as workspaceDownloadStream from './workspaceDownloadStream';
import {DELIVERY_NOTICES} from '@/lib/order-purchase-evidence';

it.each(['restricted','destroyed','unavailable'] as const)('refuses %s before opening a picker or requesting a grant',async state => {
  const picker=vi.fn();Object.defineProperty(window,'showDirectoryPicker',{value:picker,configurable:true});
  const grant=vi.fn();
  render(<WorkspaceDownload orderId="order-1" deliveryAccessState={state} requestGrant={grant}/>);
  expect(screen.getByRole('alert').textContent).toBe(DELIVERY_NOTICES[state]);
  expect(screen.queryByRole('button',{name:/download/i})).toBeNull();
  expect(picker).not.toHaveBeenCalled();expect(grant).not.toHaveBeenCalled();expect(fileGrant).not.toHaveBeenCalled();
});

it('aborts an in-progress download when delivery becomes restricted',async () => {
  Object.defineProperty(window,'showDirectoryPicker',{value:undefined,configurable:true});
  let signal:AbortSignal|undefined;
  const grant=vi.fn((_order:string,operation:AbortSignal) => {signal=operation;return new Promise<never>(() => {});});
  const view=render(<WorkspaceDownload orderId="order-1" deliveryAccessState="within_order_terms" requestGrant={grant}/>);
  fireEvent.click(await screen.findByRole('button',{name:'Download files'}));
  expect(signal?.aborted).toBe(false);
  view.rerender(<WorkspaceDownload orderId="order-1" deliveryAccessState="restricted" requestGrant={grant}/>);
  expect(signal?.aborted).toBe(true);
  expect(screen.getByRole('alert').textContent).toBe(DELIVERY_NOTICES.restricted);
  expect(screen.queryByRole('button',{name:/download/i})).toBeNull();
});
const bundle=()=>({delivery_type:'workspace_direct' as const,session_id:'00000000-0000-4000-8000-000000000001',download_number:1,downloads_remaining:2,files:[{index:0,filename:'retail.csv',size:3,
  url:'https://synthetic.s3.eu-west-1.amazonaws.com/file?X-Amz-SignedHeaders=host%3Bif-match',headers:{'If-Match':'"e"'},expires_at:new Date(Date.now()+60000).toISOString()}]});
afterEach(() => {cleanup();vi.useRealTimers();Reflect.deleteProperty(window,'showDirectoryPicker');vi.unstubAllGlobals();vi.restoreAllMocks();vi.resetAllMocks();});
const returnedFile=()=>({filename:'retail.csv',size:3,url:'https://synthetic.s3.eu-west-1.amazonaws.com/file?X-Amz-SignedHeaders=host%3Bif-match',headers:{'If-Match':'"e"'},expires_at:new Date(Date.now()+60000).toISOString()});
it('enables the browser download when the picker is absent and shows fallback copy',async () => {
  render(<WorkspaceDownload orderId="order-1" requestGrant={vi.fn()} />);
  const button=await screen.findByRole('button',{name:'Download files'});
  expect(button.hasAttribute('disabled')).toBe(false);
  expect(screen.getByText(/usual Downloads location/)).toBeTruthy();
  expect(screen.queryByText(/Create a folder inside Downloads/)).toBeNull();
  expect(screen.queryByText(/Use desktop Chrome or Edge/)).toBeNull();
});
it('saves each verified fallback file with a sanitized download name and revokes its URL',async () => {
  const data=bundle();data.files[0].filename='../retail.csv';data.files.push({...data.files[0],index:1,filename:'second.csv'});
  const grant=vi.fn(async () => data);
  fileGrant.mockImplementation(async (_order,_session,index) => ({...returnedFile(),filename:data.files[index].filename}));
  const fetcher=vi.fn(async () => new Response(new Uint8Array([1,2,3]),{status:200}));vi.stubGlobal('fetch',fetcher);
  const create=vi.fn(() => 'blob:synthetic');const revoke=vi.fn();
  vi.stubGlobal('URL',Object.assign(class extends URL {},{createObjectURL:create,revokeObjectURL:revoke}));
  const clicks:string[]=[];vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(function(this:HTMLAnchorElement){clicks.push(this.download);});
  render(<WorkspaceDownload orderId="order-1" requestGrant={grant} />);
  await screen.findByRole('button',{name:'Download files'});
  vi.useFakeTimers();
  await act(async () => {fireEvent.click(screen.getByRole('button',{name:'Download files'}));});
  expect(screen.getByText(/Saved 2 files/)).toBeTruthy();
  expect(clicks).toEqual(['001-.._retail.csv','002-second.csv']);
  expect(create).toHaveBeenCalledTimes(2);expect(revoke).toHaveBeenCalledOnce();
  expect(revoke.mock.invocationCallOrder[0]).toBeLessThan(create.mock.invocationCallOrder[1]);
  await act(async () => {vi.advanceTimersByTime(30000);});
  expect(revoke).toHaveBeenCalledTimes(2);
  expect(fetcher).toHaveBeenCalledWith(returnedFile().url,expect.objectContaining({headers:{'If-Match':'"e"'},credentials:'omit',redirect:'error'}));
  expect(fileGrant).toHaveBeenCalledTimes(2);
  expect(grant).toHaveBeenCalledExactlyOnceWith('order-1',expect.any(AbortSignal),expect.any(String),true);
});
it('revokes a pending fallback URL when the component unmounts',async () => {
  fileGrant.mockResolvedValue(returnedFile());
  vi.stubGlobal('fetch',vi.fn(async () => new Response(new Uint8Array([1,2,3]),{status:200})));
  const revoke=vi.fn();vi.stubGlobal('URL',Object.assign(class extends URL {},{createObjectURL:vi.fn(() => 'blob:synthetic'),revokeObjectURL:revoke}));
  vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(() => undefined);
  const view=render(<WorkspaceDownload orderId="order-1" requestGrant={vi.fn(async () => bundle())} />);
  await screen.findByRole('button',{name:'Download files'});
  vi.useFakeTimers();
  await act(async () => {fireEvent.click(screen.getByRole('button',{name:'Download files'}));});
  expect(revoke).not.toHaveBeenCalled();
  view.unmount();
  expect(revoke).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(30000);
  expect(revoke).toHaveBeenCalledOnce();
});
it('rejects changed or truncated fallback files before triggering a browser save',async () => {
  fileGrant.mockResolvedValue(returnedFile());
  const click=vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(() => undefined);
  const fetcher=vi.fn().mockResolvedValueOnce(new Response(null,{status:412})).mockResolvedValueOnce(new Response(new Uint8Array([1,2]),{status:200}));
  vi.stubGlobal('fetch',fetcher);
  render(<WorkspaceDownload orderId="order-1" requestGrant={vi.fn(async () => bundle())} />);
  fireEvent.click(await screen.findByRole('button',{name:'Download files'}));
  expect((await screen.findByRole('alert')).textContent).toContain('file has changed');
  fireEvent.click(screen.getByRole('button',{name:'Download files'}));
  expect((await screen.findByRole('alert')).textContent).toContain('could not be completed');
  expect(click).not.toHaveBeenCalled();
});
it('cancels the fallback while waiting for a file grant',async () => {
  const grant=vi.fn(async () => bundle());
  fileGrant.mockImplementation((_order,_session,_index,signal,waiting) => {
    waiting(60);return new Promise((_resolve,reject) => signal.addEventListener('abort',() => reject(signal.reason),{once:true}));
  });
  render(<WorkspaceDownload orderId="order-1" requestGrant={grant} />);
  fireEvent.click(await screen.findByRole('button',{name:'Download files'}));
  await screen.findByText(/delivery is busy/);
  fireEvent.click(screen.getByRole('button',{name:'Cancel download'}));
  expect((await screen.findByText(/Download cancelled/)).textContent).toContain('Downloads location');
  expect(grant).toHaveBeenCalledOnce();
});
it('reuses the fallback allocation request ID after an unknown response',async () => {
  let loseResponse!: (failure:Error) => void;
  post.mockImplementationOnce(() => new Promise((_resolve,reject) => {loseResponse=reject;}))
    .mockResolvedValueOnce({data:bundle()});
  fileGrant.mockResolvedValue(returnedFile());
  vi.stubGlobal('fetch',vi.fn(async () => new Response(new Uint8Array([1,2,3]),{status:200})));
  vi.stubGlobal('URL',Object.assign(class extends URL {},{createObjectURL:vi.fn(() => 'blob:synthetic'),revokeObjectURL:vi.fn()}));
  vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(() => undefined);
  render(<WorkspaceDownload orderId="order-1" />);
  const button=await screen.findByRole('button',{name:'Download files'});
  fireEvent.click(button);
  fireEvent.click(button);
  expect(post).toHaveBeenCalledOnce();
  await act(async () => loseResponse(new Error('lost response')));
  await screen.findByRole('alert');
  expect(fileGrant).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Download files'}));
  expect(await screen.findByText(/Saved 1 file/)).toBeTruthy();
  expect(post).toHaveBeenCalledTimes(2);
  expect(post.mock.calls[0][1]).toEqual({request_id:expect.any(String),browser_fallback:true});
  expect(post.mock.calls[1][1]).toEqual(post.mock.calls[0][1]);
  expect(fileGrant).toHaveBeenCalledOnce();
});

it.each([
  {label:'directory-required conflict',status:409,data:{detail:{code:'WORKSPACE_DOWNLOAD_REQUIRES_DIRECTORY'}},message:/browser that can save to a folder/},
  {label:'unrelated conflict',status:409,data:{detail:{code:'ANOTHER_CONFLICT'}},message:/could not be completed/},
  {label:'older server field refusal',status:422,data:{detail:[{loc:['body','browser_fallback'],type:'extra_forbidden'}]},message:/could not be completed/},
  {label:'access refusal',status:403,data:{},message:/does not currently include download access/},
])('fails closed on $label before requesting any file',async ({status,data,message}) => {
  post.mockRejectedValue({isAxiosError:true,response:{status,data}});
  const fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);
  render(<WorkspaceDownload orderId="order-1" />);
  fireEvent.click(await screen.findByRole('button',{name:'Download files'}));
  expect((await screen.findByRole('alert')).textContent).toMatch(message);
  expect(post).toHaveBeenCalledExactlyOnceWith('/seller-workspace/orders/order-1/download',
    {request_id:expect.any(String),browser_fallback:true},{signal:expect.any(AbortSignal)});
  if (status === 422) {
    await act(async () => {fireEvent.click(screen.getByRole('button',{name:'Download files'}));});
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[1][1]).toEqual(post.mock.calls[0][1]);
  }
  expect(fileGrant).not.toHaveBeenCalled();expect(fetcher).not.toHaveBeenCalled();
});
it('reports a clear error when a fallback file cannot fit in memory',async () => {
  fileGrant.mockResolvedValue(returnedFile());
  vi.stubGlobal('fetch',vi.fn(async () => new Response(new Uint8Array([1,2,3]),{status:200})));
  const NativeBlob=Blob;
  vi.stubGlobal('Blob',class extends NativeBlob {constructor(parts?:BlobPart[],options?:BlobPropertyBag){
    if (parts?.length) throw new RangeError('out of memory');super(parts,options);
  }});
  render(<WorkspaceDownload orderId="order-1" requestGrant={vi.fn(async () => bundle())} />);
  fireEvent.click(await screen.findByRole('button',{name:'Download files'}));
  expect((await screen.findByRole('alert')).textContent).toContain('too large for your browser');
});
it('rejects an oversized fallback file before requesting its file grant or fetching it',async () => {
  const data=bundle();data.files[0].size=1_000_000_001;
  const fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);
  render(<WorkspaceDownload orderId="order-1" requestGrant={vi.fn(async () => data)} />);
  fireEvent.click(await screen.findByRole('button',{name:'Download files'}));
  expect((await screen.findByRole('alert')).textContent).toContain('Chrome, Edge, or another browser that can save to a folder');
  expect(fileGrant).not.toHaveBeenCalled();expect(fetcher).not.toHaveBeenCalled();
});
it('chooses a folder before requesting access and downloads only after an explicit click',async () => {
  const directory={};const picker=vi.fn(async () => directory);Object.defineProperty(window,'showDirectoryPicker',{value:picker,configurable:true});
  const grant=vi.fn(async () => {expect(picker).toHaveBeenCalledOnce();return bundle();});
  stream.mockResolvedValue('ai-market-synthetic');
  render(<WorkspaceDownload orderId="order-1" requestGrant={grant} />);
  expect(grant).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Choose folder and download'}));
  expect(await screen.findByText(/Saved 1 file/)).toBeTruthy();
  expect(grant).toHaveBeenCalledExactlyOnceWith('order-1',expect.any(AbortSignal),expect.any(String));
  expect(stream.mock.calls[0][1]).toBe(directory);
});
it('does not consume access when the folder picker is cancelled',async () => {
  Object.defineProperty(window,'showDirectoryPicker',{value:vi.fn(async () => {throw new DOMException('cancel','AbortError');}),configurable:true});
  const grant=vi.fn();render(<WorkspaceDownload orderId="order-1" requestGrant={grant} />);
  fireEvent.click(screen.getByRole('button',{name:'Choose folder and download'}));
  await screen.findByText(/Download cancelled/);
  expect(grant).not.toHaveBeenCalled();
});
it('ignores late grant responses after leaving the page',async () => {
  Object.defineProperty(window,'showDirectoryPicker',{value:vi.fn(async () => ({})),configurable:true});
  let resolve!: (value:ReturnType<typeof bundle>) => void;
  const grant=vi.fn(() => new Promise<ReturnType<typeof bundle>>(done => {resolve=done;}));
  const view=render(<WorkspaceDownload orderId="order-1" requestGrant={grant} />);
  fireEvent.click(screen.getByRole('button',{name:'Choose folder and download'}));
  await screen.findByText(/Checking access/);view.unmount();
  await act(async () => resolve(bundle()));
  expect(stream).not.toHaveBeenCalled();
});

it('reuses the allocation request after an unknown response',async () => {
  Object.defineProperty(window,'showDirectoryPicker',{value:vi.fn(async () => ({})),configurable:true});
  post.mockRejectedValueOnce(new Error('lost response')).mockResolvedValueOnce({data:bundle()});
  stream.mockResolvedValue('ai-market-synthetic');
  render(<WorkspaceDownload orderId="order-1" />);
  fireEvent.click(screen.getByRole('button',{name:'Choose folder and download'}));
  await screen.findByRole('alert');
  fireEvent.click(screen.getByRole('button',{name:'Choose folder and download'}));
  await screen.findByText(/Saved 1 file/);
  expect(post).toHaveBeenCalledTimes(2);
  expect(post.mock.calls[0][1]).toEqual({request_id:expect.any(String)});
  expect(post.mock.calls[1][1]).toEqual(post.mock.calls[0][1]);
});

it('allows a new attempt in a folder-capable browser after a fallback refusal',async () => {
  const data=bundle();data.files.push({...data.files[0],index:1,filename:'big.csv',size:1_000_000_001});
  post.mockRejectedValueOnce({isAxiosError:true,response:{status:409,data:{detail:{code:'WORKSPACE_DOWNLOAD_REQUIRES_DIRECTORY'}}}})
    .mockResolvedValueOnce({data});
  const view=render(<WorkspaceDownload orderId="order-1" />);
  fireEvent.click(await screen.findByRole('button',{name:'Download files'}));
  expect((await screen.findByRole('alert')).textContent).toContain('browser that can save to a folder');
  expect(post).toHaveBeenCalledOnce();
  view.unmount();

  const directory={};
  const picker=vi.fn(async () => directory);
  Object.defineProperty(window,'showDirectoryPicker',{value:picker,configurable:true});
  stream.mockResolvedValue('ai-market-synthetic');
  render(<WorkspaceDownload orderId="order-1" />);
  fireEvent.click(await screen.findByRole('button',{name:'Choose folder and download'}));
  expect(await screen.findByText(/Saved 2 files/)).toBeTruthy();
  expect(post).toHaveBeenCalledTimes(2);
  expect(post.mock.calls[1][1]).toEqual({request_id:expect.any(String)});
  expect(picker.mock.invocationCallOrder[0]).toBeLessThan(post.mock.invocationCallOrder[1]);
  expect(stream).toHaveBeenCalledWith(data,directory,expect.any(AbortSignal),expect.any(Function),expect.any(Function));
});

it('reports a browser save failure as an incomplete download, not user cancellation',async () => {
  Object.defineProperty(window,'showDirectoryPicker',{value:vi.fn(async () => ({})),configurable:true});
  stream.mockRejectedValue(new DOMException('write failed','AbortError'));
  render(<WorkspaceDownload orderId="order-1" requestGrant={vi.fn(async () => bundle())} />);
  fireEvent.click(screen.getByRole('button',{name:'Choose folder and download'}));
  expect((await screen.findByRole('alert')).textContent).toContain('The download could not be completed');
  expect(screen.queryByText(/Download cancelled/)).toBeNull();
});

it('shows the rate wait and leaves cancellation available without allocating again',async () => {
  Object.defineProperty(window,'showDirectoryPicker',{value:vi.fn(async () => ({})),configurable:true});
  const grant=vi.fn(async () => bundle());
  fileGrant.mockImplementation((_order,_session,_index,signal,waiting) => {
    waiting(60);
    return new Promise((_resolve,reject) => signal.addEventListener('abort',() => reject(signal.reason),{once:true}));
  });
  stream.mockImplementation(async (value,_directory,_signal,_progress,loadGrant) => {await loadGrant(value.files[0]);});
  render(<WorkspaceDownload orderId="order-1" requestGrant={grant}/>);
  fireEvent.click(screen.getByRole('button',{name:'Choose folder and download'}));
  await screen.findByText(/File 1 of 1: delivery is busy. Retrying in 60 seconds/);
  expect(grant).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button',{name:'Cancel download'}));
  await screen.findByText(/Download cancelled/);
  expect(fileGrant).toHaveBeenCalledOnce();expect(grant).toHaveBeenCalledOnce();
});
it('keeps at most one fallback object URL alive across a multi-file download',async () => {
  const data=bundle();for (let i=1;i<5;i++) data.files.push({...data.files[0],index:i,filename:`f${i}.csv`});
  fileGrant.mockImplementation(async (_order,_session,index) => ({...returnedFile(),filename:data.files[index].filename}));
  vi.stubGlobal('fetch',vi.fn(async () => new Response(new Uint8Array([1,2,3]),{status:200})));
  const live=new Set<string>();let peak=0;let n=0;
  vi.stubGlobal('URL',Object.assign(class extends URL {},{
    createObjectURL:vi.fn(() => {const url=`blob:${n++}`;live.add(url);peak=Math.max(peak,live.size);return url;}),
    revokeObjectURL:vi.fn((url:string) => {live.delete(url);}),
  }));
  vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(() => undefined);
  render(<WorkspaceDownload orderId="order-1" requestGrant={vi.fn(async () => data)} />);
  await screen.findByRole('button',{name:'Download files'});
  vi.useFakeTimers();
  await act(async () => {fireEvent.click(screen.getByRole('button',{name:'Download files'}));});
  expect(screen.getByText(/Saved 5 files/)).toBeTruthy();
  expect(n).toBe(5);expect(peak).toBe(1);
  await act(async () => {vi.advanceTimersByTime(30000);});
  expect(live.size).toBe(0);
});
it('refuses an oversized later fallback file before fetching any file',async () => {
  const data=bundle();data.files.push({...data.files[0],index:1,filename:'big.csv',size:1_000_000_001});
  const fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);
  render(<WorkspaceDownload orderId="order-1" requestGrant={vi.fn(async () => data)} />);
  fireEvent.click(await screen.findByRole('button',{name:'Download files'}));
  expect((await screen.findByRole('alert')).textContent).toContain('Chrome, Edge, or another browser that can save to a folder');
  expect(fileGrant).not.toHaveBeenCalled();expect(fetcher).not.toHaveBeenCalled();
});

it('accepts files at the memory boundary even when their total exceeds it',async () => {
  const data=bundle();data.files[0].size=1_000_000_000;
  data.files.push({...data.files[0],index:1,filename:'second.csv'});
  const save=vi.spyOn(workspaceDownloadStream,'saveWorkspaceFile').mockResolvedValue('synthetic.csv');
  vi.stubGlobal('URL',Object.assign(class extends URL {},{createObjectURL:vi.fn(() => 'blob:synthetic'),revokeObjectURL:vi.fn()}));
  vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(() => undefined);
  render(<WorkspaceDownload orderId="order-1" requestGrant={vi.fn(async () => data)} />);
  fireEvent.click(await screen.findByRole('button',{name:'Download files'}));
  expect(await screen.findByText(/Saved 2 files/)).toBeTruthy();
  expect(save.mock.calls.map(([entry]) => entry)).toEqual(data.files);
});
