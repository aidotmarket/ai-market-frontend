import {afterEach,describe,expect,it,vi} from 'vitest';
import axios, {AxiosError, type AxiosResponse} from 'axios';
const client=vi.hoisted(() => ({post:vi.fn()}));
vi.mock('./client',() => ({api:client}));
import {requestWorkspaceDownload,requestWorkspaceFile,validateWorkspaceDownload,validateWorkspaceFileGrant} from './sellerWorkspaceDownload';
const grant=() => ({filename:'file.csv',size:42,url:'https://synthetic.s3.eu-west-1.amazonaws.com/file?X-Amz-SignedHeaders=host%3Bif-match',headers:{'If-Match':'"e"'},expires_at:new Date(Date.now()+300000).toISOString()});
const rejected=(status=429,retry:unknown='60') => ({isAxiosError:true,response:{status,headers:{'retry-after':retry}}});
it.each(['','eu.','us.','fedramp.'])('accepts the fixed R2 %s endpoint', jurisdiction => {
  const file={...grant(),url:`https://${'d'.repeat(32)}.${jurisdiction}r2.cloudflarestorage.com/bucket/file?X-Amz-SignedHeaders=host%3Bif-match`};
  expect(validateWorkspaceFileGrant(file)).toBe(file);
});
it.each(['evil.r2.cloudflarestorage.com',`${'d'.repeat(32)}.r2.cloudflarestorage.com.evil.example`,`${'d'.repeat(32)}.evil.r2.cloudflarestorage.com`])('rejects unapproved R2 host %s',host => {
  expect(() => validateWorkspaceFileGrant({...grant(),url:`https://${host}/bucket/file?X-Amz-SignedHeaders=host%3Bif-match`})).toThrow();
});
afterEach(() => {vi.useRealTimers();vi.resetAllMocks();});
it('waits for 429 then retries the same file in the same session without allocating another download',async () => {
  vi.useFakeTimers();client.post.mockRejectedValueOnce(rejected()).mockResolvedValue({data:grant()});
  const waiting=vi.fn();const signal=new AbortController().signal;
  const task=requestWorkspaceFile('order','session',42,signal,waiting);
  await vi.advanceTimersByTimeAsync(59999);expect(client.post).toHaveBeenCalledTimes(1);expect(waiting).toHaveBeenCalledWith(60);
  await vi.advanceTimersByTimeAsync(1);await expect(task).resolves.toMatchObject({filename:'file.csv'});
  expect(client.post.mock.calls[1]).toEqual(client.post.mock.calls[0]);expect(waiting).toHaveBeenLastCalledWith(null);
});
it('cancels a pending wait without another request',async () => {
  vi.useFakeTimers();client.post.mockRejectedValue(rejected());const abort=new AbortController();
  const task=requestWorkspaceFile('order','session',0,abort.signal).catch(error => error);
  await vi.advanceTimersByTimeAsync(0);abort.abort();expect(await task).toBe(abort.signal.reason);
  await vi.advanceTimersByTimeAsync(180000);expect(client.post).toHaveBeenCalledTimes(1);
});
it('stops after three rate retries',async () => {
  vi.useFakeTimers();const error=rejected();client.post.mockRejectedValue(error);
  const task=requestWorkspaceFile('order','session',0,new AbortController().signal).catch(error => error);
  await vi.advanceTimersByTimeAsync(180000);expect(await task).toBe(error);expect(client.post).toHaveBeenCalledTimes(4);
});
it.each([403,404,409,503])('does not replay a %s response',async status => {
  const error=rejected(status);client.post.mockRejectedValue(error);
  await expect(requestWorkspaceFile('order','session',0,new AbortController().signal)).rejects.toBe(error);
  expect(client.post).toHaveBeenCalledTimes(1);
});
it.each(['120','nonsense','-1'])('does not shorten or guess unsupported Retry-After %s',async retry => {
  const error=rejected(429,retry);client.post.mockRejectedValue(error);
  await expect(requestWorkspaceFile('order','session',0,new AbortController().signal)).rejects.toBe(error);
  expect(client.post).toHaveBeenCalledTimes(1);
});
it('honors an HTTP-date Retry-After',async () => {
  vi.useFakeTimers();vi.setSystemTime(new Date('2026-09-08T12:00:00Z'));
  client.post.mockRejectedValueOnce(rejected(429,'Tue, 08 Sep 2026 12:00:30 GMT')).mockResolvedValue({data:grant()});
  const task=requestWorkspaceFile('order','session',0,new AbortController().signal);
  await vi.advanceTimersByTimeAsync(29999);expect(client.post).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);await task;expect(client.post).toHaveBeenCalledTimes(2);
});

const session='00000000-0000-4000-8000-000000000001';
const manifest={delivery_type:'workspace_direct' as const,session_id:session,download_number:1,downloads_remaining:1,
  files:[{filename:'file.csv',size:42,index:0}]};
const signal=new AbortController().signal;
describe.each([
  ['alibaba_oss','sales.oss-cn-hongkong.aliyuncs.com'],
  ['tencent_cos','sales-123.cos.ap-singapore.myqcloud.com'],
] as const)('%s delivery', (provider, host) => {
  const bundle={...manifest,provider,allowed_grant_host:host};
  const file=()=>({...grant(),url:'https://'+host+'/file?X-Amz-SignedHeaders=host%3Bif-match'});
  const request=()=>requestWorkspaceFile('order',session,0,signal,undefined,bundle);
  it('requires both manifest fields and accepts only the bound authority',()=>{
    expect(validateWorkspaceDownload(bundle)).toBe(bundle);
    expect(validateWorkspaceFileGrant(file(),bundle)).toMatchObject({url:file().url});
    expect(()=>validateWorkspaceFileGrant(file())).toThrow();
    for(const bad of [{provider:undefined},{allowed_grant_host:undefined},{provider:'r2'},
      {allowed_grant_host:host+'.example'},{allowed_grant_host:'https://'+host},
      {allowed_grant_host:'sales.oss-cn-beijing.aliyuncs.com'},{allowed_grant_host:'sales.cos.ap-singapore.myqcloud.com'},
      {allowed_grant_host:'sales-123-123.cos.ap-singapore.myqcloud.com'},{allowed_grant_host:'sales.cos.ap-hongkong.myqcloud.com'}])
      expect(()=>validateWorkspaceDownload({...bundle,...bad})).toThrow();
    expect(()=>validateWorkspaceFileGrant(grant(),bundle)).toThrow();
  });
  it.each([
    'http://'+host, 'https://x.'+host, 'https://'+host+'.evil', 'https://'+host+':443', 'https://'+host+':444',
    'https://@'+host, 'https://user:pass@'+host, 'https://'+host+'@evil', 'https://'+host.toUpperCase(),
    'https://'+host.replace('sales','other'), 'https://'+host.replace('123','456').replace('hongkong','us-west-1'),
    'https://'+host.replace('singapore','tokyo').replace('hongkong','us-west-1'),
    'https://'+host.replace('sales','%73ales'), 'https://'+host+'\\@evil', 'https://'+host+'.',
  ])('refuses %s before fetch', origin => {
    expect(()=>validateWorkspaceFileGrant({...file(),url:origin+'/file?X-Amz-SignedHeaders=host%3Bif-match'},bundle)).toThrow();
  });
  it.each(['#','#x','&X-Amz-SignedHeaders=host%3Bif-match','&x-amz-signedheaders=other','&X-Amz-%53ignedHeaders=other',
    '%3Bhost','%3BIf-Match','%3BRange','%3Bif-match','%3B'])('rejects duplicate or changed signed parameters %j',suffix=>{
    expect(()=>validateWorkspaceFileGrant({...file(),url:file().url+suffix},bundle)).toThrow();
  });
  it.each([{}, {'If-Match':'e'}, {'If-Match':'"e"','if-match':'"other"'}, {'If-Match':'"e"',Range:'bytes=0-1'},
    {'if-match':'"e"'}, {'If-Match':'"a", "b"'}])('rejects invalid grant headers %j',headers=>{
    expect(()=>validateWorkspaceFileGrant({...file(),headers},bundle)).toThrow();
  });
  // Exercise Axios's real success and error transforms with raw response bodies.
  function respond(status:number,data:string) {
    const transport=axios.create({adapter:async config => {
      const response:AxiosResponse={config,status,data,statusText:'',headers:{'retry-after':'1'}};
      if (status>=400) throw new AxiosError('Refused',undefined,config,undefined,response);
      return response;
    }});
    client.post.mockImplementationOnce((url,body,options) => transport.post(url,body,options));
  }
  it('rejects duplicate wire keys before JSON parsing, including escaped names',async()=>{
    respond(200,JSON.stringify(file()).replace('"If-Match":','"If-\\u004datch":"other","If-Match":'));
    await expect(request()).rejects.toThrow('Invalid download response');
  });
  it.each(['','<html>Busy</html>'])('retries a 429 with body %j',async body=>{
    vi.useFakeTimers();
    respond(429,body);
    respond(200,JSON.stringify(file()));
    const task=request();
    await vi.advanceTimersByTimeAsync(1000);
    await expect(task).resolves.toMatchObject({filename:'file.csv'});
    expect(client.post).toHaveBeenCalledTimes(2);
  });
  it.each([[503,''],[503,'<html>Busy</html>'],[422,'[{"loc":"a"},{"loc":"b"}]']] as const)('preserves the Axios error for %s %j',async (status,body)=>{
    respond(status,body);
    await expect(request()).rejects.toMatchObject({isAxiosError:true,response:{status}});
  });
  it('preserves the file attempt error code',async()=>{
    respond(409,'{"detail":{"code":"DOWNLOAD_FILE_ATTEMPTS_EXHAUSTED"}}');
    await expect(request()).rejects.toMatchObject({response:{status:409,data:{detail:{code:'DOWNLOAD_FILE_ATTEMPTS_EXHAUSTED'}}}});
  });
  it('renews a stale link once with the same file and session, preserving the match',async()=>{
    const stale={...file(),expires_at:'2000-01-01'};
    client.post.mockResolvedValueOnce({data:stale}).mockResolvedValueOnce({data:file()});
    expect((await request()).headers['If-Match']).toBe('"e"');
    expect(client.post.mock.calls[0][0]).toBe('/seller-workspace/orders/order/download/'+session+'/files/0');
    expect(client.post.mock.calls[1]).toEqual(client.post.mock.calls[0]);
    client.post.mockResolvedValueOnce({data:stale}).mockResolvedValueOnce({data:{...file(),headers:{'If-Match':'"other"'}}});
    await expect(request()).rejects.toThrow();
  });
  it('stops at the attempt limit without retrying another file',async()=>{
    const error={isAxiosError:true,response:{status:409,data:{detail:{code:'DOWNLOAD_FILE_ATTEMPTS_EXHAUSTED'}}}};
    client.post.mockRejectedValue(error);
    await expect(request()).rejects.toBe(error);
    expect(client.post).toHaveBeenCalledOnce();
  });
  it('shares the three-grant limit across API expiry and pre-fetch renewal',async()=>{
    const budget={remaining:3};
    const load=()=>requestWorkspaceFile('order',session,0,signal,undefined,bundle,budget);
    client.post.mockResolvedValueOnce({data:{...file(),expires_at:'2000-01-01'}}).mockResolvedValue({data:file()});
    await load();
    await load();
    await expect(load()).rejects.toThrow('Download link expired');
    expect(client.post).toHaveBeenCalledTimes(3);
  });
});

it('retries only the preflight timeout with the original UUID', async()=>{
  const timeout={isAxiosError:true,response:{status:504,data:{detail:{code:'DOWNLOAD_PREFLIGHT_TIMEOUT',retryable:true}}}};
  client.post.mockRejectedValueOnce(timeout).mockResolvedValueOnce({data:manifest});
  await requestWorkspaceDownload('order',signal,session);
  expect(client.post.mock.calls[0][1]).toEqual({request_id:session});
  expect(client.post.mock.calls[1]).toEqual(client.post.mock.calls[0]);
  client.post.mockRejectedValueOnce(rejected(504));
  await expect(requestWorkspaceDownload('order',signal,session)).rejects.toBeTruthy();
  expect(client.post).toHaveBeenCalledTimes(3);
});
