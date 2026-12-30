import type {SellerWorkspaceCapabilities} from '@/api/sellerWorkspace';

export const storageProfiles = {
  alibaba_oss: {
    name: 'Alibaba Cloud OSS', cloud: 'Alibaba Cloud', account: 'UID', keys: ['AccessKey ID', 'AccessKey Secret'],
    regions: ['oss-ap-southeast-1', 'oss-cn-hongkong', 'oss-us-west-1', 'oss-us-east-1', 'oss-eu-central-1', 'oss-eu-west-1', 'oss-ap-northeast-1'],
    pricing: 'https://www.alibabacloud.com/help/en/oss/billing-overview',
    policy: 'https://www.alibabacloud.com/help/en/oss/user-guide/access-control-base-on-ram-policy',
  },
  tencent_cos: {
    name: 'Tencent Cloud COS', cloud: 'Tencent Cloud', account: 'APPID', keys: ['SecretId', 'SecretKey'],
    regions: ['ap-hongkong', 'ap-singapore', 'na-siliconvalley', 'na-ashburn', 'eu-frankfurt', 'ap-tokyo'],
    pricing: 'https://www-sg.tencentcloud.com/document/product/436/10373',
    policy: 'https://intl.cloud.tencent.com/pt/document/product/436/54318',
  },
};

export type StorageConnector = keyof typeof storageProfiles;
export const connectors: StorageConnector[] = ['alibaba_oss', 'tencent_cos'];
export const providerNames = {
  aws: 'AWS S3', r2: 'Cloudflare R2',
  alibaba_oss: storageProfiles.alibaba_oss.name, tencent_cos: storageProfiles.tencent_cos.name,
};

export function connectorRegions(capabilities: SellerWorkspaceCapabilities | null, provider: StorageConnector) {
  const stage = capabilities?.providers?.[provider];
  if (!capabilities?.master?.enabled || capabilities.master.status !== 'available' ||
      !stage?.connect?.enabled || stage.connect.status !== 'available' || !Array.isArray(stage.regions)) return [];
  return storageProfiles[provider].regions.filter(region => stage.regions!.includes(region));
}

export function hasStorageConnectors(capabilities: SellerWorkspaceCapabilities | null) {
  return connectors.some(provider => connectorRegions(capabilities, provider).length > 0);
}

export function validBucket(provider: StorageConnector, bucket: string, account: string) {
  if (!/^[0-9]{1,32}$/.test(account) || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)) return false;
  if (provider === 'alibaba_oss') return true;
  const suffix = '-' + account;
  if (!bucket.endsWith(suffix)) return false;
  const stem = bucket.slice(0, -suffix.length);
  return !!stem && !stem.endsWith('-') && !stem.endsWith(suffix);
}

export function validGrantHost(provider: StorageConnector, host: string) {
  const [bucket, ...parts] = host.split('.');
  const oss = provider === 'alibaba_oss';
  const account = oss ? '0' : bucket.split('-').at(-1)!;
  return validBucket(provider, bucket, account) && storageProfiles[provider].regions.some(region =>
    parts.join('.') === (oss ? region + '.aliyuncs.com' : 'cos.' + region + '.myqcloud.com'));
}

export const disclosureVersion = 'v1';
export const costConsent = {bandwidth_cost_acknowledged: true, disclosure_version: disclosureVersion} as const;
