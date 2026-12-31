import { vi } from 'vitest';
import axios from 'axios';
import { refreshAccessToken } from '@/api/client';

export function accessToken(sub: string | undefined, session_id: string | null = 'session-1', jti = 'original') {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return encode({ alg: 'HS256' }) + '.' + encode({ sub, session_id: session_id ?? undefined, jti }) + '.signature';
}

export async function refreshWith(token: string) {
  vi.spyOn(axios, 'post').mockResolvedValueOnce({ data: { access_token: token } });
  await refreshAccessToken();
}

export function rotationCases(userId: string) {
  return [
    ['another account', accessToken('other-user'), false],
    ['missing subject', accessToken(undefined), false],
    ['missing session', accessToken(userId, null), false],
    ['unreadable token', 'bad.token.signature', false],
    ['another session', accessToken(userId, 'session-2'), true],
  ] as const;
}
