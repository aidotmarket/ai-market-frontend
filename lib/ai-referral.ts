import type { NextRequest, NextResponse } from 'next/server';
import { detectAiBot } from './aiBot';
import { LISTING_UUID } from './listing-http-status';

const COOKIE_NAME = 'aim_ai_ref';
const MAX_AGE = 86400;
const HOST_SOURCES = new Map([
  ['chatgpt.com', 'chatgpt'], ['chatgpt.com.', 'chatgpt'],
  ['www.chatgpt.com', 'chatgpt'], ['chat.openai.com', 'chatgpt'],
  ['perplexity.ai', 'perplexity'], ['www.perplexity.ai', 'perplexity'],
  ['labs.perplexity.ai', 'perplexity'], ['claude.ai', 'claude'],
  ['gemini.google.com', 'gemini'], ['copilot.microsoft.com', 'copilot'],
]);
const TAG_SOURCES = new Map([
  ['chatgpt', 'chatgpt'], ['chatgpt.com', 'chatgpt'],
  ['perplexity', 'perplexity'], ['perplexity.ai', 'perplexity'],
  ['claude', 'claude'], ['gemini', 'gemini'],
  ['copilot', 'copilot'], ['copilot.microsoft.com', 'copilot'],
]);
const AUTOMATED_VISITOR = /\b(?:googlebot|bingbot|duckduckbot|yandexbot|baiduspider|crawler|spider|bytespider|claude-searchbot|claude-user|facebookexternalhit|twitterbot|slackbot|linkedinbot|discordbot|whatsapp|ahrefsbot|semrushbot|applebot|go-http-client|python-requests|headlesschrome|curl|wget|ai-market-e2e-harness)\b/i;

export function carryAIReferralTag(request: NextRequest, target: URL) {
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

function referralSource(request: NextRequest) {
  const agent = request.headers.get('user-agent');
  if (!agent || detectAiBot(agent) || AUTOMATED_VISITOR.test(agent)) return;
  if (request.method !== 'GET' || request.headers.has('rsc') ||
      request.headers.has('next-router-prefetch') || request.headers.has('next-router-segment-prefetch') ||
      /prefetch|prerender/i.test(`${request.headers.get('purpose')} ${request.headers.get('sec-purpose')}`)) return;
  const destination = request.headers.get('sec-fetch-dest');
  if (destination && destination !== 'document') return;

  const tags = request.nextUrl.searchParams.getAll('utm_source');
  if (tags.length > 1) return;
  const tag = tags[0] ? TAG_SOURCES.get(tags[0].toLowerCase()) : undefined;
  const referrer = request.headers.get('referer');
  if (!referrer) return tag;
  if (/[\s,\\\x00-\x1f\x7f]/.test(referrer)) return;
  const authority = /^https?:\/\/([^/?#]+)/i.exec(referrer)?.[1];
  if (!authority || authority.includes('@')) return;
  const url = new URL(referrer);
  if (!url.hostname || url.port) return;
  const host = HOST_SOURCES.get(authority.replace(/:\d+$/, '').toLowerCase());
  return host && tag && host !== tag ? undefined : host ?? tag;
}

function canonicalIp(ip: string) {
  if (/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(ip)) {
    return ip.split('.').every(part => Number(part) <= 255) ? ip : undefined;
  }
  if (!ip.includes(':') || !/^[\da-f:.]+$/i.test(ip)) return;
  const hex = new URL(`http://[${ip}]/`).hostname.slice(1, -1);
  // IPv4 and its mapped IPv6 spelling share one budget.
  const mapped = /^::ffff:([\da-f]{1,4}):([\da-f]{1,4})$/.exec(hex);
  if (mapped) {
    const upper = Number.parseInt(mapped[1], 16);
    const lower = Number.parseInt(mapped[2], 16);
    return [upper >> 8, upper & 255, lower >> 8, lower & 255].join('.');
  }
  return hex;
}

async function visitorKey(request: NextRequest, secret: string) {
  // Railway public ingress overwrites XFF with "caller, edge". This feature
  // is enabled only on that ingress and consumes no other client IP header.
  if (!process.env.RAILWAY_PROJECT_ID) return;
  const forwarded = request.headers.get('x-forwarded-for')?.split(',').map(ip => ip.trim());
  if (forwarded?.length !== 2 || !canonicalIp(forwarded[1])) return;
  const ip = canonicalIp(forwarded[0]);
  if (!ip) return;
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const digest = await crypto.subtle.sign('HMAC', key, encoder.encode(`promote-ai-visitor:${ip}`));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function attributeAIVisit(
  request: NextRequest, response: NextResponse, apiBase: string, secret: string, listingId: unknown,
) {
  if (request.nextUrl.origin !== 'https://ai.market' || typeof listingId !== 'string' || !LISTING_UUID.test(listingId)) return;
  try {
    const source = referralSource(request);
    if (!source) return;
    const visitor_key = await visitorKey(request, secret);
    if (!visitor_key) return;
    const cookie = request.cookies.get(COOKIE_NAME)?.value;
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
