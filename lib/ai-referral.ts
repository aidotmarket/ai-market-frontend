import type { NextRequest, NextResponse } from 'next/server';
import { isAutomatedVisitor } from './aiBot';
import { LISTING_UUID } from './listing-http-status';
import { detectPreviewBot } from './previewBot';
import { canonicalRailwayClientIp } from './trustedClientIp';

const COOKIE_NAME = 'aim_ai_ref';
const MAX_AGE = 86400;
type AISource = 'chatgpt' | 'perplexity' | 'claude' | 'gemini' | 'copilot';

const HOST_SOURCES = new Map<string, AISource>([
  ['chatgpt.com', 'chatgpt'], ['chatgpt.com.', 'chatgpt'],
  ['www.chatgpt.com', 'chatgpt'], ['chat.openai.com', 'chatgpt'],
  ['perplexity.ai', 'perplexity'], ['www.perplexity.ai', 'perplexity'],
  ['labs.perplexity.ai', 'perplexity'], ['claude.ai', 'claude'],
  ['gemini.google.com', 'gemini'], ['copilot.microsoft.com', 'copilot'],
]);
const TAG_SOURCES = new Map<string, AISource>([
  ['chatgpt', 'chatgpt'], ['chatgpt.com', 'chatgpt'],
  ['perplexity', 'perplexity'], ['perplexity.ai', 'perplexity'],
  ['claude', 'claude'], ['gemini', 'gemini'],
  ['copilot', 'copilot'], ['copilot.microsoft.com', 'copilot'],
]);

export function carryAIReferralTag(request: NextRequest, target: URL) {
  if (!isHumanNavigation(request)) return;
  const tags = request.nextUrl.searchParams.getAll('utm_source');
  if (tags.length > 1) {
    // Preserve ambiguity across the redirect without copying arbitrary tag values.
    target.searchParams.append('utm_source', '');
    target.searchParams.append('utm_source', '');
  } else if (tags[0]) {
    const source = TAG_SOURCES.get(tags[0].toLowerCase());
    if (source) target.searchParams.set('utm_source', source);
  }
}

function isHumanNavigation(request: NextRequest) {
  const agent = request.headers.get('user-agent');
  if (!agent?.trim() || isAutomatedVisitor(agent) || detectPreviewBot(agent) ||
      agent.toLowerCase().includes('ai-market-e2e-harness')) return false;
  if (request.method !== 'GET' || request.headers.has('rsc') ||
      request.headers.has('next-router-prefetch') || request.headers.has('next-router-segment-prefetch') ||
      /prefetch|prerender/i.test(`${request.headers.get('purpose')} ${request.headers.get('sec-purpose')}`)) return false;
  const destination = request.headers.get('sec-fetch-dest');
  return !destination || destination === 'document';
}

function referralSource(request: NextRequest) {
  const tags = request.nextUrl.searchParams.getAll('utm_source');
  if (tags.length > 1) return;
  const tag = tags[0] ? TAG_SOURCES.get(tags[0].toLowerCase()) : undefined;
  const referrer = request.headers.get('referer');
  if (!referrer) return tag;
  if (/[\s,\\\x00-\x1f\x7f]/.test(referrer)) return;
  const authority = /^https?:\/\/([^/?#]+)/i.exec(referrer)?.[1];
  if (!authority || authority.includes('@')) return;
  const url = URL.parse(referrer);
  if (!url?.hostname || url.port) return;
  const host = HOST_SOURCES.get(authority.replace(/:\d+$/, '').toLowerCase());
  return host && tag && host !== tag ? undefined : host ?? tag;
}

async function visitorKey(ip: string, secret: string) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const digest = await crypto.subtle.sign('HMAC', key, encoder.encode(`promote-ai-visitor:${ip}`));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function attributeAIVisit(
  request: NextRequest, response: NextResponse, apiBase: string, secret: string, listingId: unknown,
) {
  if (typeof listingId !== 'string' || !LISTING_UUID.test(listingId) || !isHumanNavigation(request)) return;
  const source = referralSource(request);
  if (!source) return;
  const ip = canonicalRailwayClientIp(request.headers);
  if (!ip) return;
  const cookie = request.cookies.get(COOKIE_NAME)?.value;
  return sendReferral(response, apiBase, secret, listingId, source, ip, cookie);
}

async function sendReferral(
  response: NextResponse, apiBase: string, secret: string, listingId: string,
  source: AISource, ip: string, cookie: string | undefined,
) {
  try {
    const visitor_key = await visitorKey(ip, secret);
    const beacon = await fetch(`${apiBase}/api/v1/internal/ai-referral-open`, {
      method: 'POST',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(600),
      headers: { 'content-type': 'application/json', 'x-ai-crawl-beacon-key': secret },
      body: JSON.stringify({
        listing_id: listingId, source, visitor_key, crawler: false,
        ...(cookie && cookie.length <= 4096 ? { cookie } : {}),
      }),
    });
    if (!beacon.ok) return;
    const { cookie_value } = await beacon.json();
    if (typeof cookie_value !== 'string' || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(cookie_value) || cookie_value.length > 3800) return;
    response.cookies.set(COOKIE_NAME, cookie_value, {
      domain: 'ai.market', path: '/', httpOnly: true, secure: true, sameSite: 'lax', maxAge: MAX_AGE,
    });
    response.headers.set('Cache-Control', 'private, no-store');
  } catch {
    // Attribution is best effort. A beacon error leaves navigation intact.
  }
}
