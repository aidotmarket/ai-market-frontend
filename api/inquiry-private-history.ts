import { api, type OwnedRequest } from './client';
import { privateReadOptions } from './privateReads';

const unansweredOutcomes = [
  'interrupted', 'failed', 'no_matches', 'retrieval_unavailable',
  'answer_unverified', 'surface_disabled', 'rate_limited', 'unsupported_language',
] as const;
type UnansweredOutcome = (typeof unansweredOutcomes)[number];

type PrivateTurn =
  | { question: string; outcome: 'answer'; answer: string }
  | { question: string; outcome: UnansweredOutcome; answer: null };
export type PrivateInquiryHistory = { turns: PrivateTurn[] }[];

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && !value.includes('\0');

function readHistory(data: unknown): PrivateInquiryHistory | null {
  if (!record(data) || !Array.isArray(data.attachments)) return null;
  const history: PrivateInquiryHistory = [];
  for (const attachment of data.attachments) {
    if (!record(attachment) || !Array.isArray(attachment.turns) || !attachment.turns.length) return null;
    const turns: PrivateTurn[] = [];
    for (const turn of attachment.turns) {
      if (!record(turn) || !text(turn.question)) return null;
      const { question, outcome, answer } = turn;
      if (outcome === 'answer' && text(answer)) {
        turns.push({ question, outcome, answer });
      } else {
        const code = unansweredOutcomes.find((code) => code === outcome);
        if (!code || answer !== null) return null;
        turns.push({ question, outcome: code, answer });
      }
    }
    history.push({ turns });
  }
  return history;
}

export async function getPrivateInquiryHistory(id: string, signal: AbortSignal): Promise<PrivateInquiryHistory | null> {
  const options = {
    ...privateReadOptions,
    fetchOptions: { ...privateReadOptions.fetchOptions, referrerPolicy: 'no-referrer', redirect: 'error' },
    skipAuthReplay: true,
    timeout: 15_000,
    signal,
  } satisfies Pick<OwnedRequest, 'adapter' | 'fetchOptions' | 'skipAuthReplay' | 'timeout' | 'signal'>;
  try {
    const { data, status } = await api.get<unknown>(`/inquiries/${encodeURIComponent(id)}/private-history`, options);
    return status === 200 && !signal.aborted ? readHistory(data) : null;
  } catch {
    // Transport failures can include the response body. Keep them local.
    return null;
  }
}
