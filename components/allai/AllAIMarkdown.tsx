import Markdown from 'react-markdown';
import type { Element, Root } from 'hast';

const listingUrl = /^https?:\/\/(?:www\.)?ai\.market\/(?:listings|l)\/[^/?#\\\s]+\/?(?:[?#]\S*)?$/i;
const listingPrice = /^\d[\d.,]* [A-Z]{3}$/;

function plainText(element: Element) {
  const [child] = element.children;
  return element.children.length === 1 && child?.type === 'text' ? child.value.trim() : '';
}

function labelMarketplaceLinks() {
  return (tree: Root) => {
    function visit(parent: Root | Element, listingTitle = '') {
      const children: Root['children'] = parent.children;
      const elements = children.filter((child): child is Element => child.type === 'element');
      elements.forEach((element, index) => {
        const previous = elements[index - 1];
        const previousTitle = elements[index - 2];
        if (element.tagName !== 'a') {
          // allAI can send a dataset's title, price and URL as three paragraphs.
          const title = element.tagName === 'p' && element.children.length === 1 && previous?.tagName === 'p' &&
            listingPrice.test(plainText(previous)) && previousTitle?.tagName === 'p'
            ? plainText(previousTitle) : '';
          visit(element, title);
          return;
        }

        const { href, title } = element.properties;
        const label = plainText(element);
        if (typeof href !== 'string' || !listingUrl.test(href) || !listingUrl.test(label) ||
            new URL(href).href !== new URL(label).href) return;

        const inlineTitle = previous?.tagName === 'strong' ? plainText(previous) : '';
        const linkTitle = typeof title === 'string' ? title.trim() : '';
        element.children = [{ type: 'text', value: linkTitle || inlineTitle || listingTitle || 'View listing' }];
      });
    }

    visit(tree);
  };
}

export default function AllAIMarkdown({ children, theme = 'dark' }: {
  children: string;
  theme?: 'light' | 'dark';
}) {
  const isDark = theme === 'dark';
  return (
    <Markdown
      rehypePlugins={[labelMarketplaceLinks]}
      components={{
        p: ({ children }) => <p className="mb-2 last:mb-0">{children}</p>,
        strong: ({ children }) => (
          <strong className={isDark ? 'font-semibold text-white' : 'font-semibold'}>{children}</strong>
        ),
        em: ({ children }) => <em className="italic">{children}</em>,
        a: ({ href, children }) => (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className={isDark ? 'text-blue-400 underline hover:text-blue-300' : 'text-blue-700 underline hover:text-blue-800'}
          >
            {children}
          </a>
        ),
        ul: ({ children }) => <ul className="list-disc pl-4 mb-2 space-y-1">{children}</ul>,
        ol: ({ children }) => <ol className="list-decimal pl-4 mb-2 space-y-1">{children}</ol>,
        li: ({ children }) => <li>{children}</li>,
        code: ({ children }) => (
          <code className={`rounded px-1 py-0.5 text-xs font-mono ${isDark ? 'bg-white/10' : 'bg-black/5'}`}>
            {children}
          </code>
        ),
      }}
    >
      {children}
    </Markdown>
  );
}
