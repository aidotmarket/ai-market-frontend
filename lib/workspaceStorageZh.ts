import type {StorageConnector} from './workspaceStorage';

export function storageZh(provider: StorageConnector) {
  const oss = provider === 'alibaba_oss';
  const cloud = oss ? '阿里云' : '腾讯云';
  const bucket = oss ? '存储空间' : '存储桶';
  const egress = oss ? '外网流出流量' : '外网下行流量';
  const user = oss ? ' RAM 用户' : '子用户';
  const access = oss ? '访问控制 RAM' : '访问管理 CAM';
  const id = oss ? 'AccessKey ID' : 'SecretId';
  const secret = oss ? 'AccessKey Secret' : 'SecretKey';

  return {
    form: {
      connect: `连接${cloud} ${oss ? 'OSS' : 'COS'}`,
      replace: `更换${cloud} ${oss ? 'OSS' : 'COS'}的访问密钥`,
      intro: `请使用专门存放待售文件的私有${bucket}。单独创建一个${user}，仅授予下方的读取权限。`,
      account: oss ? '输入阿里云账号的 UID。' : '输入腾讯云账号的 APPID。',
      region: `选择${bucket}所在的地域。`,
      residency: {
        heading: '您的数据存在哪里，传到哪里',
        files: `您的文件保留在您所选地域的自有${bucket}中。除您选择上传的公开样本文件外，ai.market 不复制或存储这些文件。ai.market 会保留文件名、文件大小和上架信息。`,
        download: `买家直接从您的${bucket}下载文件。如果买家在另一个国家或地区，这可能构成数据跨境传输。`,
        regions: `只能连接列表中的地域。不提供中国大陆地域。香港或新加坡的地域在列表中时，您可以使用该地域的${bucket}。`,
        responsibility: '您必须有权将您的数据传到境外，包括个人数据、测绘数据和其他受当地法律限制的数据。您必须遵守美国和当地的出口管制及制裁规定。请参阅',
        terms: '《条款和条件》第 7.3、9.1 和 9.3 条',
        advice: '这不是法律建议。如有疑问，请咨询您自己的顾问。',
      },
      bucket: oss ? '输入存储空间名称。' : '输入完整的存储桶名称，包含连字符和 APPID（例如 data-1234567890）。',
      folder: `输入${bucket}内的文件夹名称。`,
      scope: `选择连接${bucket}内的一个文件夹或整个${bucket}。`,
      confirm: `请阅读上方说明，确认允许访问整个${bucket}。`,
      policy: `将此只读策略复制到${access}，并授权给该${user}。`,
      range: (path: string) => `访问范围为${path || '整个' + bucket}。`,
      invalid: `请输入${oss ? 'UID' : 'APPID'}和${bucket}名称。名称只能包含小写字母、数字或连字符。文件夹名称不得包含通配符或策略变量，开头和结尾不得有斜杠。也可以确认允许访问整个${bucket}。`,
      keys: [`输入该${user}的 ${id}。`, `输入该${user}的 ${secret}。`],
      readOnly: `这些密钥对该专用${bucket}只有读取权限。`,
      note: '断开连接后将停止生成新的下载链接。成功更换密钥后，请禁用或删除旧密钥。',
      security: '连接云存储前，请先在卖家设置中完成登录安全步骤。',
      failed: `请检查账号、地域、${bucket}和只读策略。确保访问范围内至少有一个文件，且密钥处于启用状态。如果访问权限已被撤销，请使用新密钥。`,
      checking: '正在检查连接…',
      verifyReplace: '验证并更换密钥',
      verifyConnect: '验证并连接',
      cancel: '取消',
    },
    guide: {
      titles: ['您的账号', `创建${bucket}`, '添加文件', '连接到 ai.market'],
      steps: [
        (oss ? '请使用您的阿里云账号 UID。' : '请使用您的腾讯云账号 APPID。它也位于存储桶名称的末尾。') +
          `请核实您的账号注册地，以及您是否可以依法将这些数据提供至境外（数据出境）。仅凭${bucket}所在的地域，不能证明数据出境合规。`,
        `请创建一个私有${bucket}来存放待售文件。选择连接表单中提供的地域。` +
          (oss ? '地域名称中只需包含一次 oss-。' : '请复制完整的存储桶名称，包括连字符和 APPID。'),
        `将文件上传到${bucket}内的一个文件夹。记下文件夹名称和地域。如果在批准后更改了文件，请保存您的选择并重新批准。`,
        `单独创建一个${user}。在连接表单中填写${bucket}和文件夹，并将只读策略复制到${access}。为该用户创建新密钥。如果访问被拒绝，请检查策略和文件夹。如果密钥已被撤销，请在 Workspace（工作区）中更换密钥。`,
      ],
      downloads: '买家通过公网直接下载文件。撤销访问权限后将停止生成新的下载链接。',
      cost: `Cloudflare R2 的${egress}免费，而您的账号需按${egress}和请求次数付费。连接前请查看您账号适用的费率。`,
      cors: `请在${bucket}的${oss ? '跨域设置' : '跨域访问 CORS 设置'}中添加下方规则。请保持${bucket}为私有。`,
    },
    disclosure: {
      binding: '以下中文翻译仅供参考，以英文为准。',
      billing: `请使用您自己的${bucket}，由您的账号直接付费。不支持请求者付费和第三方付费。AI Market 仅验证读取权限。`,
      charges: `您确认：您拥有此${bucket}，并由您的账号直接向${cloud}支付${egress}和请求（包括 GET 和 HEAD 请求）产生的费用。买家下载会占用您的带宽。AI Market 不从这些费用中赚取差价。`,
      validation: '云端验证是未来将推出的功能。验证时读取数据可能产生额外费用。启用前将向您展示相关条款。',
      accept: `我确认拥有此${bucket}，并同意由我的云账号承担这些费用。`,
    },
  };
}
