import {storageProfiles, validBucket, type StorageConnector} from '@/lib/workspaceStorage';

export function connectorPolicy(provider: StorageConnector, account: string, region: string, bucket: string,
  prefix: string, wholeBucketConfirmed: boolean) {
  if (!storageProfiles[provider].regions.includes(region) || !validBucket(provider, bucket, account)) return null;
  if (wholeBucketConfirmed ? prefix !== '' : !prefix) return null;
  // Match the server's printable UTF-8 path and reject policy syntax before constructing either resource.
  if (new TextEncoder().encode(prefix).length > 1024 || /\p{C}|(?! )\p{Z}|[*?$%{}[\]\\]/u.test(prefix) ||
      prefix.endsWith('/') || prefix.split('/').some(part => part === '.' || part === '..' || (!part && prefix))) return null;

  const root = prefix ? prefix + '/' : '';
  if (provider === 'alibaba_oss') {
    const resource = 'acs:oss:*:*:' + bucket;
    return JSON.stringify({Version: '1', Statement: [
      {Effect: 'Allow', Action: ['oss:ListObjects'], Resource: [resource],
        ...(root && {Condition: {StringLike: {'oss:Prefix': [root + '*']}}})},
      {Effect: 'Allow', Action: ['oss:GetObject'], Resource: [resource + '/' + root + '*']},
    ]}, null, 2);
  }

  const resource = 'qcs::cos:' + region + ':uid/' + account + ':' + bucket;
  return JSON.stringify({version: '2.0', statement: [
    {effect: 'allow', action: ['name/cos:GetBucket'], resource: [resource + '/*'],
      ...(root && {condition: {string_like: {'cos:prefix': [root + '*']}}})},
    {effect: 'allow', action: ['name/cos:HeadObject', 'name/cos:GetObject'], resource: [resource + '/' + root + '*']},
  ]}, null, 2);
}
