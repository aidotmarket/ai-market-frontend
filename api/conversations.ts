import type { AxiosRequestConfig } from 'axios';
import { api, type OwnedRequest } from './client';
import { actorBoundPrivateReadOptions, privateReadOptions, type ActorRequestScope } from './privateReads';
import type {
  ConversationListItem,
  ConversationDetail,
  ConversationReplyAck,
  ConversationPollResponse,
} from '@/types';

export async function createInquiry(
  listingId: string,
  question: string,
  requestSeller = false,
  signal?: AbortSignal,
): Promise<ConversationDetail> {
  const options: AxiosRequestConfig & Pick<OwnedRequest, 'skipAuthReplay'> = { skipAuthReplay: requestSeller, signal };
  const res = await api.post<ConversationDetail>('/conversations/', {
    listing_id: listingId,
    question,
    request_seller: requestSeller,
  }, options);
  return res.data;
}

export async function getMyConversations(
  role: 'buyer' | 'seller',
  page = 1,
  perPage = 20
): Promise<ConversationListItem[]> {
  const res = await api.get<ConversationListItem[]>('/conversations/mine', {
    params: {
      role,
      page: Number.isFinite(page) ? Math.max(1, Math.floor(page)) : 1,
      per_page: Number.isFinite(perPage) ? Math.min(100, Math.max(1, Math.floor(perPage))) : 20,
    },
  });
  return res.data;
}

export async function getConversation(
  id: string,
  signal?: AbortSignal,
  scope?: ActorRequestScope,
): Promise<ConversationDetail> {
  const path = `/conversations/${encodeURIComponent(id)}`;
  const options = scope ? actorBoundPrivateReadOptions(scope, signal) : signal ? { ...privateReadOptions, signal } : undefined;
  const res = options ? await api.get<ConversationDetail>(path, options) : await api.get<ConversationDetail>(path);
  return res.data;
}

export async function replyToConversation(
  id: string,
  content: string,
  role: 'buyer' | 'seller'
): Promise<ConversationReplyAck> {
  const options: AxiosRequestConfig & Pick<OwnedRequest, 'skipAuthReplay'> = { skipAuthReplay: true };
  const res = await api.post<ConversationReplyAck>(
    `/conversations/${encodeURIComponent(id)}/reply`,
    { content, role },
    options,
  );
  return res.data;
}

export async function pollConversation(
  id: string,
  since: string,
  scope?: ActorRequestScope,
): Promise<ConversationPollResponse> {
  const res = await api.get<ConversationPollResponse>(
    `/conversations/${encodeURIComponent(id)}/poll`,
    { ...(scope && actorBoundPrivateReadOptions(scope)), params: { since } }
  );
  return res.data;
}
