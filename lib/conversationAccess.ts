import { isAxiosError } from 'axios';

export function isConversationAccessLoss(error: unknown): boolean {
  return isAxiosError(error) && [401, 403, 404].includes(error.response?.status ?? 0);
}
