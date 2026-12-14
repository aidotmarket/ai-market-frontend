import type { submitDataRequestResponse } from '@/api/data-requests';
import { isAnonymousSafeOutcome, type AnonymousSafeOutcome } from '@/lib/i18n/anonymous-allai';
import type { ConversationMessage } from '@/types';
import { isRequestId } from '../buyer-request-publication';

type MessageText = ConversationMessage['content'];
type ResponseFields = Parameters<typeof submitDataRequestResponse>[1];

export type RespondDraft = {
  proposal: ResponseFields['proposal'];
  proposedPrice: string;
  timeline: NonNullable<ResponseFields['proposed_timeline']>;
  open: boolean;
};

export type RespondSubmission = {
  readonly accountId: string;
  readonly draft: Readonly<RespondDraft>;
  readonly payload: Readonly<ResponseFields>;
  outcome: 'refused' | 'unconfirmed' | 'conflict';
};

type RespondConfirmation = { key: string; responseId: string };

export function sameRespondDraft(a: Readonly<RespondDraft>, b: Readonly<RespondDraft>) {
  return a.proposal === b.proposal && a.proposedPrice === b.proposedPrice && a.timeline === b.timeline && a.open === b.open;
}

export function emptyRespondDraft(open = false): RespondDraft {
  return { proposal: '', proposedPrice: '', timeline: '', open };
}

type TurnResult =
  | { kind: 'answered'; answer: MessageText }
  | { kind: 'fallback'; outcome: AnonymousSafeOutcome }
  | { kind: 'failed' }
  | { kind: 'interrupted' };

type Turn = {
  ordinal: number;
  question: MessageText;
  result: TurnResult | { kind: 'pending' };
  origin?: { draftRevision: number } | { ordinal: number };
};

type Drafts = {
  listing: { question: MessageText; recoveredFrom?: number };
  respond: RespondDraft;
};

export type Journey = keyof Drafts;
export type Snapshot<K extends Journey = Journey> = {
  [J in K]: {
    kind: J;
    revision: number;
    draftRevision: number;
    draft: Drafts[J];
  } & (J extends 'listing' ? { turns: Turn[]; accountId?: string | null } : {
    accountId?: string | null;
    submission?: RespondSubmission;
    confirmation?: RespondConfirmation;
  });
}[K];

export type Action =
  | { type: 'edit-question'; question: MessageText }
  | { type: 'bind-listing'; accountId: string }
  | { type: 'begin-turn' }
  | { type: 'finish-turn'; ordinal: number; result: Exclude<TurnResult, { kind: 'interrupted' }> }
  | { type: 'interrupt-turn'; ordinal: number }
  | { type: 'recover-question'; ordinal: number; draftRevision: number }
  | { type: 'edit-response'; draft: RespondDraft }
  | { type: 'bind-response'; accountId: string | null }
  | { type: 'dispatch-response'; submission: RespondSubmission }
  | ({ type: 'resolve-response' } & (
    | ({ outcome: 'confirmed' } & RespondConfirmation)
    | { key: string; outcome: 'refused' | 'conflict' }
  ));

export function initialSnapshot(kind: Journey): Snapshot {
  const versions = { revision: 0, draftRevision: 0 };
  return kind === 'listing'
    ? { kind, ...versions, draft: { question: '' }, turns: [] }
    : { kind, ...versions, draft: emptyRespondDraft() };
}

function editQuestion(state: Snapshot<'listing'>, question: string, recoveredFrom?: number) {
  if (state.draft.question === question && state.draft.recoveredFrom === recoveredFrom) return state;
  const draft = recoveredFrom === undefined ? { question } : { question, recoveredFrom };
  return { ...state, draftRevision: state.draftRevision + 1, draft };
}

function transition(state: Snapshot, action: Action): Snapshot | undefined {
  if (state.kind === 'respond') return transitionRespond(state, action);
  const last = state.turns.at(-1);
  switch (action.type) {
    case 'bind-listing':
      if (state.accountId !== null) return;
      return { ...state, accountId: action.accountId };
    case 'edit-question':
      return state.draft.question === action.question ? state : editQuestion(state, action.question);
    case 'begin-turn': {
      const question = state.draft.question;
      if (!question.trim() || last?.result.kind === 'pending') return;
      const { recoveredFrom } = state.draft;
      const origin = recoveredFrom === undefined ? { draftRevision: state.draftRevision } : { ordinal: recoveredFrom };
      const turn: Turn = { ordinal: state.turns.length + 1, question, result: { kind: 'pending' }, origin };
      return { ...editQuestion(state, ''), turns: [...state.turns, turn] };
    }
    case 'interrupt-turn':
    case 'finish-turn': {
      if (last?.ordinal !== action.ordinal || last.result.kind !== 'pending') return;
      const result: unknown = action.type === 'interrupt-turn' ? { kind: 'interrupted' } : action.result;
      if (!validTurnResult(result) || result.kind === 'pending') return;
      // Project only defined fields, even if a caller passes a larger event object.
      const terminal = result.kind === 'answered' ? { kind: result.kind, answer: result.answer }
        : result.kind === 'fallback' ? { kind: result.kind, outcome: result.outcome }
          : { kind: result.kind };
      return { ...state, turns: [...state.turns.slice(0, -1), { ...last, result: terminal }] };
    }
    case 'recover-question': {
      if (state.draftRevision !== action.draftRevision || action.ordinal < 1) return;
      const turn = state.turns[action.ordinal - 1];
      if (!turn || turn.result.kind === 'answered' || turn.result.kind === 'pending') return;
      return editQuestion(state, turn.question, turn.origin && 'ordinal' in turn.origin ? turn.origin.ordinal : turn.ordinal);
    }
  }
}

function copyRespondDraft({ proposal, proposedPrice, timeline, open }: Readonly<RespondDraft>): RespondDraft {
  return { proposal, proposedPrice, timeline, open };
}

function transitionRespond(state: Snapshot<'respond'>, action: Action): Snapshot<'respond'> | undefined {
  const { submission } = state;
  switch (action.type) {
    case 'bind-response':
      if (state.accountId != null || state.accountId === action.accountId
        || (submission && submission.accountId !== action.accountId)) return;
      return { ...state, accountId: action.accountId };
    case 'edit-response':
      return sameRespondDraft(state.draft, action.draft) ? state
        : { ...state, draftRevision: state.draftRevision + 1, draft: copyRespondDraft(action.draft) };
    case 'dispatch-response': {
      const { draft, payload } = action.submission;
      if (!state.draft.open || !sameRespondDraft(state.draft, draft) || state.confirmation
        || (state.accountId != null && state.accountId !== action.submission.accountId)
        || submission?.outcome === 'conflict') return;
      if (submission?.payload.client_response_id === payload.client_response_id) {
        if (submission.accountId !== action.submission.accountId || !sameRespondDraft(submission.draft, draft)
          || submission.payload.proposal !== payload.proposal
          || submission.payload.proposed_price !== payload.proposed_price
          || submission.payload.proposed_timeline !== payload.proposed_timeline) return;
        return { ...state, submission: { ...submission, outcome: 'unconfirmed' } };
      }
      if (submission?.outcome === 'unconfirmed') return;
      const { client_response_id, proposal, proposed_price, proposed_timeline } = payload;
      return {
        ...state,
        accountId: action.submission.accountId,
        submission: {
          accountId: action.submission.accountId,
          draft: copyRespondDraft(draft),
          payload: { client_response_id, proposal, proposed_price, proposed_timeline },
          outcome: 'unconfirmed',
        },
      };
    }
    case 'resolve-response': {
      if (!submission || submission.payload.client_response_id !== action.key || submission.outcome !== 'unconfirmed') return;
      if (action.outcome !== 'confirmed') return { ...state, submission: { ...submission, outcome: action.outcome } };
      const confirmed = {
        ...state, accountId: submission.accountId, submission: undefined,
        confirmation: { key: action.key, responseId: action.responseId },
      };
      return sameRespondDraft(state.draft, submission.draft)
        ? { ...confirmed, draftRevision: state.draftRevision + 1, draft: emptyRespondDraft() }
        : confirmed;
    }
  }
}

export function applyAction(state: Snapshot, action: Action): Snapshot | undefined {
  const next = transition(state, action);
  return next && next !== state ? { ...next, revision: state.revision + 1 } : next;
}

/** Read-only projection. A later accepted edit can checkpoint the interruption. */
export function interruptOnRestore(state: Snapshot): Snapshot {
  if (state.kind !== 'listing') return state;
  const last = state.turns.at(-1);
  if (!last || last.result.kind !== 'pending') return state;
  return { ...state, turns: [...state.turns.slice(0, -1), { ...last, result: { kind: 'interrupted' } }] };
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function validTurnResult(value: unknown): value is Turn['result'] {
  if (!record(value)) return false;
  switch (value.kind) {
    case 'answered':
      return typeof value.answer === 'string' && value.answer.trim().length > 0;
    case 'fallback':
      return isAnonymousSafeOutcome(value.outcome);
    case 'pending':
    case 'failed':
    case 'interrupted':
      return true;
    default:
      return false;
  }
}

function isOriginalTurn(turns: unknown[], ordinal: unknown, question: unknown, limit: number) {
  if (!isRevision(ordinal) || ordinal < 1 || ordinal > limit) return false;
  const source = turns[ordinal - 1];
  return record(source) && source.question === question && !(record(source.origin) && 'ordinal' in source.origin);
}

function validRespondDraft(value: unknown): value is RespondDraft {
  return record(value) && typeof value.proposal === 'string' && typeof value.proposedPrice === 'string'
    && typeof value.timeline === 'string' && typeof value.open === 'boolean';
}

function validConfirmation(value: unknown): value is RespondConfirmation {
  return record(value) && typeof value.key === 'string' && value.key.length === 36 && isRequestId(value.key)
    && typeof value.responseId === 'string' && isRequestId(value.responseId);
}

function validSubmission(value: unknown): value is RespondSubmission {
  if (!record(value) || !validRespondDraft(value.draft) || !value.draft.open || !record(value.payload)) return false;
  const { client_response_id, proposal, proposed_price, proposed_timeline } = value.payload;
  return (value.outcome === 'unconfirmed' || value.outcome === 'refused' || value.outcome === 'conflict')
    && typeof value.accountId === 'string' && value.accountId.length > 0
    && typeof client_response_id === 'string' && client_response_id.length === 36 && isRequestId(client_response_id)
    && typeof proposal === 'string' && proposal === value.draft.proposal.trim()
    && proposed_timeline === (value.draft.timeline.trim() || undefined)
    && (value.draft.proposedPrice === '' ? proposed_price === undefined
      : typeof proposed_price === 'number' && Number.isFinite(proposed_price)
        && proposed_price === Number(value.draft.proposedPrice));
}

export function isSnapshot(value: unknown, kind: Journey): value is Snapshot {
  if (!record(value) || value.kind !== kind || !record(value.draft)
    || !isRevision(value.revision) || !isRevision(value.draftRevision)
    || value.draftRevision > value.revision) return false;

  if (kind === 'respond') {
    const { accountId, submission, confirmation } = value;
    return validRespondDraft(value.draft)
      && (accountId == null || (typeof accountId === 'string' && accountId.length > 0))
      && (submission === undefined || (validSubmission(submission)
        && (accountId === undefined || submission.accountId === accountId)))
      && (confirmation === undefined || (validConfirmation(confirmation)
        && accountId != null && submission === undefined));
  }

  const turns = value.turns;
  const { question, recoveredFrom } = value.draft;
  const { draftRevision } = value;
  return (value.accountId == null || (typeof value.accountId === 'string' && value.accountId.length > 0))
    && typeof question === 'string' && Array.isArray(turns)
    && (recoveredFrom === undefined || isOriginalTurn(turns, recoveredFrom, question, turns.length))
    && turns.length <= value.revision && turns.every((turn, i) => record(turn)
      && turn.ordinal === i + 1 && typeof turn.question === 'string' && turn.question.trim().length > 0
      && (turn.origin === undefined || (record(turn.origin)
        && ('ordinal' in turn.origin ? isOriginalTurn(turns, turn.origin.ordinal, turn.question, i)
          : isRevision(turn.origin.draftRevision) && turn.origin.draftRevision < draftRevision)))
      && validTurnResult(turn.result) && (turn.result.kind !== 'pending' || i === turns.length - 1));
}
