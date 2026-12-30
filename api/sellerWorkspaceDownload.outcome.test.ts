import {afterEach,describe,expect,it,vi} from 'vitest';
const client=vi.hoisted(() => ({post:vi.fn()}));
vi.mock('./client',() => ({api:client}));
import {reportWorkspaceDownloadOutcome,workspaceOutcomeResult} from './sellerWorkspaceDownload';

const ok=(overrides:Record<string,unknown>={}) => ({delivery_type:'workspace_direct',session_id:'s-1',outcome:'failed',counted:false,slot_returned:true,
  already_recorded:false,download_number:1,downloads_used:0,downloads_remaining:3,failed_download_returns_remaining:9,code:null,
  message:'This download did not finish, so it does not count. You have 3 downloads remaining.',...overrides});
const refused=(status:number,detail?:unknown,headers:Record<string,unknown>={},url='/seller-workspace/orders/o/download/s/outcome') =>
  ({isAxiosError:true,config:{url},response:{status,data:detail===undefined ? undefined : {detail},headers}});
const noWait=vi.fn(async () => undefined);
afterEach(() => {vi.resetAllMocks();});

describe('reportWorkspaceDownloadOutcome',() => {
  it('posts only the outcome to the session outcome route and returns what the server recorded',async () => {
    client.post.mockResolvedValue({data:ok()});
    await expect(reportWorkspaceDownloadOutcome('order 1','sess/1','failed',noWait)).resolves.toEqual({state:'recorded',
      result:{outcome:'failed',counted:false,slot_returned:true,downloads_remaining:3,code:null}});
    expect(client.post).toHaveBeenCalledWith('/seller-workspace/orders/order%201/download/sess%2F1/outcome',{outcome:'failed'},{timeout:20000});
  });
  it('reads the limit code and a completed outcome',async () => {
    client.post.mockResolvedValueOnce({data:ok({slot_returned:false,counted:true,code:'FAILED_DOWNLOAD_RETURN_LIMIT_REACHED',downloads_remaining:0})})
      .mockResolvedValueOnce({data:ok({outcome:'completed',slot_returned:false,counted:true,downloads_remaining:2})});
    expect(await reportWorkspaceDownloadOutcome('o','s','failed',noWait)).toEqual({state:'recorded',
      result:{outcome:'failed',counted:true,slot_returned:false,downloads_remaining:0,code:'FAILED_DOWNLOAD_RETURN_LIMIT_REACHED'}});
    expect(await reportWorkspaceDownloadOutcome('o','s','completed',noWait)).toEqual({state:'recorded',
      result:{outcome:'completed',counted:true,slot_returned:false,downloads_remaining:2,code:null}});
  });
  it("reads 'completed' past the limit (the resumed session finished) as recorded, with the current count",async () => {
    client.post.mockResolvedValue({data:ok({outcome:'completed',counted:true,slot_returned:false,already_recorded:true,downloads_remaining:0,
      failed_download_returns_remaining:0,code:null,message:'Download complete. You have 0 downloads remaining.'})});
    expect(await reportWorkspaceDownloadOutcome('o','s','completed',noWait)).toEqual({state:'recorded',
      result:{outcome:'completed',counted:true,slot_returned:false,downloads_remaining:0,code:null}});
    expect(client.post).toHaveBeenCalledOnce();
  });
  it('treats an already recorded different outcome as final and keeps the recorded one',async () => {
    client.post.mockRejectedValue(refused(409,{...ok({outcome:'completed',counted:true,slot_returned:false,already_recorded:true,downloads_remaining:2}),code:'DOWNLOAD_OUTCOME_ALREADY_RECORDED'}));
    expect(await reportWorkspaceDownloadOutcome('o','s','failed',noWait)).toEqual({state:'recorded',
      result:{outcome:'completed',counted:true,slot_returned:false,downloads_remaining:2,code:'DOWNLOAD_OUTCOME_ALREADY_RECORDED'}});
    expect(client.post).toHaveBeenCalledOnce();
  });
  it.each([
    ['an unknown code with a count',{code:'SOME_FUTURE_CODE',message:'…',downloads_remaining:1},1],
    ['an unknown code without a count',{code:'SOME_FUTURE_CODE'},null],
  ])('drops the report on 409 %s',async (_name,detail,remaining) => {
    client.post.mockRejectedValue(refused(409,detail));
    expect(await reportWorkspaceDownloadOutcome('o','s','completed',noWait)).toEqual({state:'dropped',downloads_remaining:remaining});
    expect(client.post).toHaveBeenCalledOnce();
  });
  it.each([
    [403,'Access revoked'],[404,'Download not found'],[404,'Not Found'],[405,'Method Not Allowed'],[409,'plain string'],[422,[{loc:['body','outcome']}]],
  ])('drops the report without retrying on %s %j (also when the backend does not know the route)',async (status,detail) => {
    client.post.mockRejectedValue(refused(status,detail));
    expect(await reportWorkspaceDownloadOutcome('o','s','failed',noWait)).toEqual({state:'dropped',downloads_remaining:null});
    expect(client.post).toHaveBeenCalledOnce();
  });
  it('drops an answer it cannot read rather than sending it again',async () => {
    client.post.mockResolvedValue({data:{outcome:'maybe'}});
    expect(await reportWorkspaceDownloadOutcome('o','s','failed',noWait)).toEqual({state:'dropped',downloads_remaining:null});
  });
  it('repeats the same report after 429 and 503, waiting as the server asks',async () => {
    const wait=vi.fn(async () => undefined);
    client.post.mockRejectedValueOnce(refused(429,'slow',{'retry-after':'3'})).mockRejectedValueOnce(refused(503,'busy')).mockResolvedValueOnce({data:ok()});
    expect((await reportWorkspaceDownloadOutcome('o','s','failed',wait)).state).toBe('recorded');
    expect(wait.mock.calls).toEqual([[3000],[2000]]);
    expect(client.post.mock.calls[1]).toEqual(client.post.mock.calls[0]);
    expect(client.post.mock.calls[2]).toEqual(client.post.mock.calls[0]);
  });
  it('keeps the report for later, marked busy, after three busy answers or a long wait',async () => {
    client.post.mockRejectedValue(refused(503,'busy'));
    expect(await reportWorkspaceDownloadOutcome('o','s','failed',noWait)).toEqual({state:'later',busy:true});
    expect(client.post).toHaveBeenCalledTimes(3);
    client.post.mockReset();client.post.mockRejectedValue(refused(429,'slow',{'retry-after':'120'}));
    expect(await reportWorkspaceDownloadOutcome('o','s','failed',noWait)).toEqual({state:'later',busy:true});
    expect(client.post).toHaveBeenCalledOnce();
  });
  it.each([
    ['a network error',Object.assign(new Error('Network Error'),{isAxiosError:true,code:'ERR_NETWORK'})],
    ['a timeout',Object.assign(new Error('timeout'),{isAxiosError:true,code:'ECONNABORTED'})],
    ['a signed-out session',refused(401,'Token has expired')],
    ['a refused token refresh',refused(403,'CSRF check failed',{},'https://api.example/api/v1/auth/refresh')],
    ['a non-HTTP failure',new Error('boom')],
    ['a busy answer from another route',refused(503,'busy',{},'https://api.example/api/v1/auth/refresh')],
  ])('keeps the report for later, not marked busy, after %s',async (_name,error) => {
    client.post.mockRejectedValue(error);
    expect(await reportWorkspaceDownloadOutcome('o','s','failed',noWait)).toEqual({state:'later'});
    expect(client.post).toHaveBeenCalledOnce();
  });
});

it('reads only the outcome fields it needs and ignores invalid counts',() => {
  expect(workspaceOutcomeResult(ok({downloads_remaining:-1,counted:'no',code:7}))).toEqual({outcome:'failed',counted:null,slot_returned:true,downloads_remaining:null,code:null});
  expect(workspaceOutcomeResult(null)).toBeNull();
  expect(workspaceOutcomeResult({outcome:'done'})).toBeNull();
});

it('checks loss for the failed file and treats an unconfirmed loss as unrecorded',async()=>{
  client.post.mockRejectedValue(refused(409,{code:'DOWNLOAD_STORAGE_LOSS_UNCONFIRMED'}));
  expect(await reportWorkspaceDownloadOutcome('o','s','failed',noWait,0)).toEqual({state:'dropped',downloads_remaining:null,unconfirmed:true});
  expect(client.post).toHaveBeenCalledExactlyOnceWith('/seller-workspace/orders/o/download/s/outcome',{outcome:'failed',file_index:0},{timeout:20000});
});
