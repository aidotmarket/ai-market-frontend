const AI_BOT_SUBSTRINGS = [
  'gptbot',
  'oai-searchbot',
  'chatgpt-user',
  'claudebot',
  'claude-web',
  'anthropic-ai',
  'perplexitybot',
  'perplexity-user',
  'google-extended',
  'cohere-ai',
  'meta-externalagent',
];

export function detectAiBot(userAgent: string | null): boolean {
  const normalized = userAgent?.toLowerCase() ?? '';
  return AI_BOT_SUBSTRINGS.some((bot) => normalized.includes(bot));
}

// Keep referral filtering aligned with the backend's is_automated_visitor.
const AUTOMATED_VISITOR = /\b(?:googlebot|bingbot|duckduckbot|yandexbot|baiduspider|crawler|spider|bytespider|claude-searchbot|claude-user|facebookexternalhit|twitterbot|slackbot|linkedinbot|discordbot|whatsapp|ahrefsbot|semrushbot|applebot|go-http-client|python-requests|headlesschrome|curl|wget)\b/i;

export function isAutomatedVisitor(userAgent: string): boolean {
  return detectAiBot(userAgent) || AUTOMATED_VISITOR.test(userAgent);
}
