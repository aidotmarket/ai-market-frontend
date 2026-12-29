// @vitest-environment jsdom

import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationMessage } from '@/types';
import ConversationThread from './ConversationThread';

const question: ConversationMessage = {
  id: 'question', role: 'buyer', content: 'How often is this updated?', created_at: '2026-01-01T10:00:00Z',
};
const answer: ConversationMessage = {
  id: 'answer', role: 'allai', content: 'Daily.', created_at: '2026-01-01T10:01:00Z',
};

beforeEach(() => {
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
  vi.stubGlobal('scrollTo', vi.fn());
  vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(480);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  for (const root of [document.body, document.documentElement]) {
    root.style.removeProperty('overflow-y');
    root.scrollTop = 0;
  }
});

describe('ConversationThread scrolling', () => {
  it.each(['nested overflow-y-auto', 'inline overflow', 'no container'])('handles %s', (layout) => {
    const host = document.body.appendChild(document.createElement('div'));
    const container = layout === 'no container' ? null : host;
    if (layout === 'nested overflow-y-auto') {
      host.className = 'max-h-80 overflow-y-auto';
    } else if (container) {
      container.style.overflowY = 'auto';
    } else {
      document.body.style.overflowY = 'auto';
      document.documentElement.style.overflowY = 'scroll';
    }

    function thread(messages: ConversationMessage[], showTypingIndicator: boolean) {
      const content = (
        <ConversationThread messages={messages} viewerRole="buyer" showTypingIndicator={showTypingIndicator} />
      );
      return layout === 'nested overflow-y-auto' ? <div>{content}</div> : content;
    }

    function expectScroll() {
      expect(host.scrollTop).toBe(container ? 480 : 0);
      expect(document.body.scrollTop).toBe(0);
      expect(document.documentElement.scrollTop).toBe(0);
      expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
      expect(window.scrollTo).not.toHaveBeenCalled();
      host.scrollTop = 0;
    }

    const { rerender } = render(thread([question], false), { container: host });
    expectScroll();
    rerender(thread([question], true));
    expectScroll();
    rerender(thread([question, answer], true));
    expectScroll();
    rerender(thread([question, answer], false));
    expectScroll();
  });
});
