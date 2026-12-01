import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import FileBreakdown from './FileBreakdown';

describe('FileBreakdown', () => {
  it.each([{ label: 'null', groups: null }, { label: 'empty', groups: [] }])(
    'shows neutral availability copy when groups are $label',
    ({ groups }) => {
      const html = renderToStaticMarkup(<FileBreakdown groups={groups} showUnavailable />);

      expect(html).toContain('A per-file list isn&#x27;t published for this upload type.');
      expect(html).not.toContain('The seller hasn&#x27;t published');
    },
  );
});
