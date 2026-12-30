import {describe, expect, it} from 'vitest';
import {connectorPolicy} from './connectorPolicy';

describe.each([
  ['alibaba_oss', 'oss-cn-hongkong', 'sales'],
  ['tencent_cos', 'ap-singapore', 'sales-0012'],
] as const)('%s policy', (provider, region, bucket) => {
  const policy = (prefix: string, whole = false) => connectorPolicy(provider, '0012', region, bucket, prefix, whole);
  it.each(['*', '?', '$', '${user}', '%2a', '{x}', '[abc]', '../other', 'a/./b', '/a', 'a//b', 'a/', 'a\\b',
    'a\nb', 'a\u0000b', 'a\u200bb', 'a\u00a0b', '數'.repeat(342)])('refuses %j before generating text', prefix => {
    expect(policy(prefix)).toBeNull();
    expect(policy('sale/' + prefix)).toBeNull();
  });
  it('requires explicit whole-bucket confirmation', () => {
    expect(policy('')).toBeNull();
    expect(policy('data', true)).toBeNull();
    expect(policy('', true)).toContain(bucket + '/*');
    expect(policy('', true)).not.toMatch(/condition/i);
  });
  it('binds the folder and only read actions', () => {
    const rules = JSON.parse(policy('data/été')!);
    if (provider === 'alibaba_oss') {
      expect(rules).toEqual({Version:'1', Statement:[
        {Effect:'Allow', Action:['oss:ListObjects'], Resource:['acs:oss:*:*:sales'],
          Condition:{StringLike:{'oss:Prefix':['data/été/*']}}},
        {Effect:'Allow', Action:['oss:GetObject'], Resource:['acs:oss:*:*:sales/data/été/*']},
      ]});
    } else {
      expect(rules).toEqual({version:'2.0', statement:[
        {effect:'allow', action:['name/cos:GetBucket'], resource:['qcs::cos:ap-singapore:uid/0012:sales-0012/*'],
          condition:{string_like:{'cos:prefix':['data/été/*']}}},
        {effect:'allow', action:['name/cos:HeadObject','name/cos:GetObject'], resource:['qcs::cos:ap-singapore:uid/0012:sales-0012/data/été/*']},
      ]});
    }
  });
  it('rejects custom endpoints, mainland regions and invalid bucket labels', () => {
    for (const invalid of ['ap-beijing','oss-cn-shanghai',region.toUpperCase(),region+'-internal','https://'+region])
      expect(connectorPolicy(provider,'0012',invalid,bucket,'sale',false)).toBeNull();
    for (const invalid of ['ab','a.b','a:443','-name','name-','a%20b','a'.repeat(64), '127.0.0.1'])
      expect(connectorPolicy(provider,'0012',region,invalid,'sale',false)).toBeNull();
  });
});

it.each(['sales','sales-12','sales-0012-0012','sales--0012','-0012'])('rejects a bad APPID binding in %s', bucket => {
  expect(connectorPolicy('tencent_cos','0012','ap-singapore',bucket,'data',false)).toBeNull();
});
