import axios from 'axios';

const en = {
  action: 'Publish an update',
  title: (title: string) => `Publish an update: ${title}`,
  name: 'Edition name',
  nameHint: 'Use 1–32 letters, digits, spaces or . - _. Start with a letter or digit.',
  invalidName: 'Enter a valid edition name. Avoid reserved names and IDs.',
  note: 'What changed',
  noteHint: 'Buyers see this. Use 1–2000 characters. Leave out contact details.',
  invalidNote: 'Describe the changes in 1–2000 characters.',
  start: 'Choose new files',
  opening: 'Opening draft…',
  cancel: 'Cancel',
  locked: 'The title, price, licence, category and tags stay as published.',
  approved: 'This update is approved. You can no longer edit it.',
  restart: 'Start the update again',
  checks: 'Checks and quality details for the previous files do not carry over.',
  buyers: 'Earlier buyers keep the files they bought and get an email that a new edition is available. They do not get the new files.',
  signed: 'Licence signed. You can now publish this edition.',
  publish: 'Publish this edition',
  publishing: 'Publishing…',
  saved: 'Draft saved.',
  unsaved: 'You have unsaved changes.',
  save: 'Save private draft',
  saving: 'Saving draft…',
  edit: 'Edit the update',
  review: 'Next: Review',
  version: (date: string) => `Version of ${date}`,
  newer: 'Newer version available',
  keep: 'This order keeps the files you bought.',
  contact: 'Remove contact details from the change note.',
  failure: 'The update could not be confirmed. Try again.',
  errors: {
    EDITION_NAME_TAKEN: 'This edition name is already in use. Choose another name.',
    EDITION_FILES_UNCHANGED: 'These files match the previous edition. Start again with different files.',
    STALE_BASE_VERSION: 'The listing changed. Refresh your listings and start again.',
    DRAFT_IN_PROGRESS: 'You already have a draft in progress. Finish it before starting an update.',
    EDITION_DISABLED: 'Updates are unavailable right now.',
    STATE_STALE: 'The listing is no longer live. Check its status in Your listings.',
    AUTHORITY_REVIEW_REQUIRED: 'This listing needs an authority review before you can update it.',
  },
};

const zh: typeof en = {
  action: '发布更新',
  title: title => `发布更新：${title}`,
  name: '版本名称',
  nameHint: '请输入 1 至 32 个字符，以英文字母或数字开头。可用英文字母、数字、空格和 . - _。',
  invalidName: '请输入有效的版本名称，避免使用保留名称或标识符。',
  note: '更新内容',
  noteHint: '买家可以看到这段说明。请输入 1 至 2000 个字符，勿填写联系方式。',
  invalidNote: '请用 1 至 2000 个字符说明更新内容。',
  start: '选择新文件',
  opening: '正在打开草稿…',
  cancel: '取消',
  locked: '标题、价格、许可协议、分类和标签与已发布的商品一致。',
  approved: '你已确认此更新，无法再编辑。',
  restart: '重新开始更新',
  checks: '旧文件的检查结果和质量信息不会沿用到新版本。',
  buyers: '之前的买家会保留已购买的文件，并收到新版本上线的邮件通知。他们不会获得新文件。',
  signed: '许可协议已签署。现在可以发布此版本。',
  publish: '发布此版本',
  publishing: '正在发布…',
  saved: '草稿已保存。',
  unsaved: '你有未保存的更改。',
  save: '保存私人草稿',
  saving: '正在保存草稿…',
  edit: '编辑更新',
  review: '下一步：核对',
  version: date => `${date}的版本`,
  newer: '有新版本可用',
  keep: '此订单保留你购买时的文件。',
  contact: '请删除更新说明中的联系方式。',
  failure: '无法确认更新。请重试。',
  errors: {
    EDITION_NAME_TAKEN: '此版本名称已被使用。请换一个名称。',
    EDITION_FILES_UNCHANGED: '这些文件与上一版本相同。请重新开始并选择不同的文件。',
    STALE_BASE_VERSION: '商品已更改。请刷新商品列表后重新开始。',
    DRAFT_IN_PROGRESS: '你已有未完成的草稿。请先完成草稿，再开始更新。',
    EDITION_DISABLED: '暂时无法发布更新。',
    STATE_STALE: '商品已下架。请在商品列表中查看状态。',
    AUTHORITY_REVIEW_REQUIRED: '此商品需要先完成授权审核才能更新。',
  },
};

export const editionCopy = (locale: string) => locale === 'zh-Hans' ? zh : en;

export function editionError(error: unknown, copy: typeof en, fallback = copy.failure) {
  if (axios.isAxiosError(error)) {
    const detail = error.response?.data?.detail;
    const code = typeof detail === 'string' ? detail : detail?.code;
    if (Object.hasOwn(copy.errors, code)) return copy.errors[code as keyof typeof copy.errors];
    if (error.response?.status === 422 && (Array.isArray(detail) ? detail : [detail]).some(
      item => /Contact details are not allowed/.test(typeof item === 'string' ? item : item?.msg)
    )) return copy.contact;
    if (error.response?.status === 404) return copy.errors.EDITION_DISABLED;
  }
  return fallback;
}
