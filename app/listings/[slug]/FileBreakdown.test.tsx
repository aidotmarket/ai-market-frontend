import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import FileBreakdown from './FileBreakdown';

describe('FileBreakdown', () => {
  it.each([{ label: 'null', groups: null }, { label: 'empty', groups: [] }])(
    'omits the breakdown when groups are $label',
    ({ groups }) => {
      expect(renderToStaticMarkup(<FileBreakdown groups={groups} />)).toBe('');
    },
  );
});
