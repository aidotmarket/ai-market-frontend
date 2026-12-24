// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SellerListingEditor from './SellerListingEditor';
import { AxiosError } from 'axios';
afterEach(cleanup);

describe('Seller Workspace tags', () => {
  const paste = (input: HTMLElement, text: string) => {
    fireEvent.paste(input, { clipboardData: { getData: () => text } });
  };

  it('creates removable chips from typing and pasting, then saves normalized tags', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<SellerListingEditor onSave={onSave} />);
    const input = screen.getByLabelText('Tags');
    paste(input, ' GLP-1 receptors\r\n Diabetes Mellitus, Type 2;  ; glp-1 RECEPTORS\n Outcomes ');
    fireEvent.change(input, { target: { value: 'Obesity;' } });
    fireEvent.change(input, { target: { value: 'Longitudinal data' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.click(screen.getByRole('button', { name: 'Remove tag Outcomes' }));

    const chips = within(screen.getByRole('list', { name: 'Listing tags' })).getAllByRole('listitem');
    expect(chips.map(chip => chip.querySelector('[title]')?.textContent)).toEqual([
      'GLP-1 receptors', 'Diabetes Mellitus', 'Type 2', 'Obesity', 'Longitudinal data',
    ]);

    fireEvent.change(input, { target: { value: ' Final tag ' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save private draft' })));
    expect(onSave).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      tags: 'GLP-1 receptors, Diabetes Mellitus, Type 2, Obesity, Longitudinal data, Final tag',
    }), undefined);
  });

  it.each([
    ['listing write', `  Alpha\t Beta ; ; ${'a'.repeat(40)} ,\r\n Straße ,alpha beta,STRASSE; Gamma   Delta\n`,
      `Alpha Beta, ${'a'.repeat(40)}, Straße, Gamma Delta`],
    ['draft write', '  Data\t quality ; ; bioinformatics, Data Quality\r\n imaging ',
      'Data quality, bioinformatics, imaging'],
    ['Unicode line separators', `${'a'.repeat(25)}\u2028${'b'.repeat(25)}\u2029Straße\u0085STRASSE`,
      `${'a'.repeat(25)}, ${'b'.repeat(25)}, Straße`],
    ['Python whitespace and code point lengths', `a${' '.repeat(60)}b\u001cc; ${'😀'.repeat(40)}`,
      `a b c, ${'😀'.repeat(40)}`],
  ])('normalizes %s tags before saving', async (_name, text, expected) => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const onNext = vi.fn();
    render(<SellerListingEditor onSave={onSave} onNext={onNext} />);
    const input = screen.getByLabelText('Tags');
    fireEvent.change(input, { target: { value: text } });
    expect(input.getAttribute('aria-invalid')).toBe('false');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Next: Review →' })));
    expect(onSave).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ tags: expected }), undefined);
    expect(onNext).toHaveBeenCalledOnce();
  });

  it('keeps an overlong tag available to remove when it folds to a valid tag', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const valid = 'ß'.repeat(21);
    const overlong = 's'.repeat(42);
    render(<SellerListingEditor onSave={onSave} />);
    const input = screen.getByLabelText('Tags');
    paste(input, `${valid}; ${overlong}`);
    const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Save private draft' });
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(save.disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: `Remove tag ${overlong}` }));
    await act(async () => fireEvent.click(save));
    expect(onSave).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ tags: valid }), undefined);
  });

  it('ignores delimiter-only input and counts code points in the normalized draft total', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<SellerListingEditor onSave={onSave} />);
    const input = screen.getByLabelText('Tags');
    paste(input, ' ; \r\n,');
    expect(screen.queryByRole('list', { name: 'Listing tags' })).toBeNull();

    const tags = Array.from({ length: 23 }, (_, index) => `${String(index).padStart(2, '0')}${'😀'.repeat(38)}`);
    const lastTag = '😀'.repeat(34);
    paste(input, [...tags, lastTag].join(';'));
    const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Save private draft' });
    expect(save.disabled).toBe(false);
    fireEvent.change(input, { target: { value: 'extra' } });
    expect(save.disabled).toBe(true);
    expect(screen.getByText('Shorten your tags to 1,000 characters in total.')).toBeTruthy();
    fireEvent.change(input, { target: { value: '' } });
    await act(async () => fireEvent.click(save));
    expect(onSave).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ tags: [...tags, lastTag].join(', ') }), undefined);
  });

  it('blocks Save and Review for overlong tags and accepts exactly 40 characters', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const onNext = vi.fn();
    const maxLengthTag = 'a'.repeat(40);
    const pastedOverlong = 'b'.repeat(41);
    const oldOverlong = 'Legacy keyword '.repeat(6).trim();
    render(<SellerListingEditor onSave={onSave} onNext={onNext} initialContent={{
      title: 'Listing', description: '', category: '', tags: oldOverlong, price: '', license: '', brief: '',
    }} />);
    const input = screen.getByLabelText('Tags');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Next: Review →' }).disabled).toBe(true);
    expect(screen.getByText('Tags can be up to 40 characters — split long phrases into separate tags')).toBeTruthy();

    paste(input, `${maxLengthTag};${pastedOverlong}`);
    const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Save private draft' });
    const next = screen.getByRole<HTMLButtonElement>('button', { name: 'Next: Review →' });
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(save.disabled).toBe(true);
    fireEvent.click(save);
    fireEvent.click(next);
    expect(onSave).not.toHaveBeenCalled();
    expect(onNext).not.toHaveBeenCalled();

    for (const tag of [oldOverlong, pastedOverlong]) fireEvent.click(screen.getByRole('button', { name: `Remove tag ${tag}` }));
    fireEvent.change(input, { target: { value: 'c'.repeat(41) } });
    expect(save.disabled).toBe(true);
    expect(next.disabled).toBe(true);
    fireEvent.change(input, { target: { value: '' } });
    expect(input.getAttribute('aria-invalid')).toBe('false');
    await act(async () => fireEvent.click(next));
    expect(onSave).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ tags: maxLengthTag }), undefined);
    expect(onNext).toHaveBeenCalledOnce();
  });
});

it('uses allAI casing throughout the listing assistant text and accessible labels', () => {
  render(<SellerListingEditor assistant={vi.fn()} />);
  for (const text of [
    'allAI, our assistant, can draft this for you from your files. Review her suggestions, ask for changes, and decide what buyers will see.',
    'allAI requests use your existing starter credits. Editing and saving your draft do not use credits.',
    'allAI reads your file names and sizes to write the draft. It never opens your files.',
    'Review title with allAI',
    'See allAI’s suggested changes in your listing form, under each field.',
  ]) expect(screen.getByText(text)).toBeTruthy();
  expect(screen.getByRole('complementary', { name: 'allAI listing assistant' })).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'allAI' })).toBeTruthy();
  expect(screen.getByLabelText('Message allAI about your listing')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Change it with allAI' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Send to allAI' })).toBeTruthy();
});

it('uses allAI casing while drafting and presenting suggestions', async () => {
  let finish!: (value: { message: string; proposals: { field: 'title'; value: string; reasoning: string }[] }) => void;
  const assistant = vi.fn(() => new Promise<{ message: string; proposals: { field: 'title'; value: string; reasoning: string }[] }>(resolve => { finish = resolve; }));
  render(<SellerListingEditor assistant={assistant} />);
  fireEvent.change(screen.getByLabelText('Give allAI a starting point'), { target: { value: 'Retail sales' } });
  fireEvent.click(screen.getByRole('button', { name: 'Ask allAI to draft my listing' }));
  expect(screen.getByRole('button', { name: 'allAI is working…' })).toBeTruthy();
  expect(screen.getByRole('status').textContent).toBe('allAI is preparing suggestions…');
  await act(async () => finish({ message: 'Ready', proposals: [{ field: 'title', value: 'Retail sales', reasoning: '' }] }));
  expect(screen.getByText('allAI suggests')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Use all allAI suggestions' })).toBeTruthy();
});

it.each([
  [409, 'allAI is already working or receiving too many requests. Your draft is still here. Try again shortly.'],
  [429, 'allAI is already working or receiving too many requests. Your draft is still here. Try again shortly.'],
  [500, 'allAI could not respond. Your draft is still here. Try again.'],
])('uses allAI casing in the %s recovery message', async (status, message) => {
  const assistant = vi.fn().mockRejectedValue(new AxiosError('failure', undefined, undefined, undefined, { status } as never));
  render(<SellerListingEditor assistant={assistant} />);
  fireEvent.change(screen.getByLabelText('Give allAI a starting point'), { target: { value: 'Retail sales' } });
  fireEvent.click(screen.getByRole('button', { name: 'Ask allAI to draft my listing' }));
  expect(await screen.findByText(message)).toBeTruthy();
});

it('uses allAI casing when updated files need a new description', () => {
  const { rerender } = render(<SellerListingEditor sourceVersion={2} initialContent={{ brief: '', title: '', description: 'Previous description', category: '', tags: '', price: '', license: '' }} />);
  expect(screen.getByRole('button', { name: 'Ask allAI to update it' })).toBeTruthy();
  expect(screen.getByText('allAI is unavailable. Edit the description and confirm it matches your files.')).toBeTruthy();
  rerender(<SellerListingEditor sourceVersion={2} initialContent={{ brief: '', title: '', description: 'Previous description', category: '', tags: '', price: '', license: '' }} assistant={vi.fn()} />);
  expect(screen.getByText('Add a brief above before asking allAI to update it.')).toBeTruthy();
});

describe('allAI seller listing review', () => {
  it('describes why Looks good is disabled and marks only the empty active editor', () => {
    render(<SellerListingEditor />);
    const hint = 'Add or accept title text before marking it reviewed.';
    const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Looks good', description: hint });
    const title = screen.getByLabelText('Title');
    const tags = screen.getByLabelText('Tags');
    const hintId = screen.getByText(hint).id;
    expect(hintId).toBeTruthy();
    expect(button.getAttribute('aria-describedby')).toBe(hintId);
    expect(button.disabled).toBe(true);
    expect(title.closest('.border-amber-300')).toBeTruthy();
    expect(tags.closest('.border-amber-300')).toBeNull();

    fireEvent.change(title, { target: { value: 'Retail sales' } });
    expect(button.disabled).toBe(false);
    expect(button.hasAttribute('aria-describedby')).toBe(false);
    expect(screen.queryByText(hint)).toBeNull();
    expect(title.closest('.border-amber-300')).toBeNull();

    fireEvent.change(title, { target: { value: '   ' } });
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('aria-describedby')).toBe(hintId);
  });

  it.each([[false, 'smooth'], [true, 'instant']])(
    'scrolls the resumed and newly active editors without moving focus (reduced motion: %s)',
    (reducedMotion, behavior) => {
      const scroll = vi.fn();
      const originalScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
      Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scroll });
      const matchMedia = vi.fn().mockReturnValue({ matches: reducedMotion });
      vi.stubGlobal('matchMedia', matchMedia);
      try {
        render(<SellerListingEditor savedVersion={1} initialContent={{
          brief: 'Retail sales', title: '', description: 'Weekly sales by region', category: '', tags: '', price: '', license: '',
        }} />);
        expect(scroll).toHaveBeenCalledExactlyOnceWith({ block: 'nearest', behavior });
        const title = screen.getByLabelText('Title');
        expect(scroll.mock.contexts[0]).toBe(title.parentElement);
        expect(document.activeElement).toBe(document.body);

        const description = screen.getByLabelText('Description');
        act(() => description.focus());
        expect(matchMedia).toHaveBeenCalledWith('(prefers-reduced-motion: reduce)');
        expect(scroll).toHaveBeenCalledTimes(2);
        expect(scroll).toHaveBeenLastCalledWith({ block: 'nearest', behavior });
        expect(scroll.mock.contexts[1]).toBe(screen.getByText('Description', { selector: 'label' }).parentElement);
        expect(document.activeElement).toBe(description);
        fireEvent.change(description, { target: { value: 'Updated weekly sales' } });
        expect(scroll).toHaveBeenCalledTimes(2);
      } finally {
        if (originalScroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalScroll);
        else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
        vi.unstubAllGlobals();
      }
    },
  );

  it('keeps Looks good on the empty field and advances after the seller accepts a suggestion', async () => {
    const assistant = vi.fn().mockResolvedValue({
      message: 'Draft ready',
      proposals: [{ field: 'title', value: 'Retail sales', reasoning: '' }],
    });
    const onSave = vi.fn();
    render(<SellerListingEditor assistant={assistant} onSave={onSave} />);
    const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Looks good' });
    fireEvent.click(button);
    expect(screen.getByRole('button', { name: 'Title' }).getAttribute('aria-current')).toBe('step');

    fireEvent.change(screen.getByLabelText('Give allAI a starting point'), { target: { value: 'Retail sales' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask allAI to draft my listing' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Use suggestion' }));
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    expect(screen.getByRole('button', { name: 'Title ✓' }).hasAttribute('aria-current')).toBe(false);
    expect(screen.getByRole('button', { name: 'Description' }).getAttribute('aria-current')).toBe('step');
    expect(screen.getByText('Review description with allAI')).toBeTruthy();
    expect(button.disabled).toBe(true);
    expect(screen.getByRole('button', {
      name: 'Looks good', description: 'Add or accept description text before marking it reviewed.',
    })).toBe(button);
    expect(assistant).toHaveBeenCalledTimes(1);
    expect(onSave).not.toHaveBeenCalled();
  });

  it('explains why drafting is disabled before a brief is entered',()=>{
    render(<SellerListingEditor assistant={vi.fn()} />);
    expect((screen.getByRole('button',{name:'Ask allAI to draft my listing'}) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Describe your data above to ask allAI for a draft.')).toBeTruthy();
    expect(screen.getByText(/Add or accept .* text before marking it reviewed/)).toBeTruthy();
  });
  it('explains exhausted starter credits while keeping manual editing available', async () => {
    const assistant = vi.fn().mockRejectedValue(new AxiosError('credits', undefined, undefined, undefined, { status: 402 } as never));
    render(<SellerListingEditor assistant={assistant} />);
    fireEvent.change(screen.getByLabelText('Give allAI a starting point'), { target: { value: 'Retail sales' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask allAI to draft my listing' }));
    await screen.findByText(/not enough starter credits/);
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'My own title' } });
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('My own title');
  });
  it('preserves edits across sections and ignores a cancelled response after returning', async () => {
    let finish!: (value: { message: string; proposals: never[] }) => void;
    let signal!: AbortSignal;
    const assistant = vi.fn().mockImplementationOnce((_request, requestSignal) => {
      signal = requestSignal;
      return new Promise((resolve) => { finish = resolve; });
    }).mockResolvedValue({ message: 'Fresh response', proposals: [] });
    const { rerender } = render(<SellerListingEditor assistant={assistant} active />);
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Keep my title' } });
    fireEvent.change(screen.getByLabelText('Give allAI a starting point'), { target: { value: 'Retail sales' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask allAI to draft my listing' }));
    rerender(<SellerListingEditor assistant={assistant} active={false} />);
    expect(signal.aborted).toBe(true);
    rerender(<SellerListingEditor assistant={assistant} active />);
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Keep my title');
    fireEvent.click(screen.getByRole('button', { name: 'Ask allAI to draft my listing' }));
    await screen.findByText('Fresh response');
    await act(async () => finish({ message: 'Old response', proposals: [] }));
    expect(screen.queryByText('Old response')).toBeNull();
  });
  it('does not send seller content when the listing assistant is unavailable', () => {
    render(<SellerListingEditor />);
    fireEvent.change(screen.getByLabelText('Give allAI a starting point'), { target: { value: 'Retail sales by region' } });
    expect((screen.getByRole('button', { name: 'Ask allAI to draft my listing' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/allAI listing assistance is not connected yet/)).toBeTruthy();
  });

  it('requires seller acceptance and ignores proposed price or ownership changes', async () => {
    const assistant = vi.fn().mockResolvedValue({ message: 'Here is a draft for your review.', proposals: [
      { field: 'title', value: 'Regional retail sales', reasoning: 'Describes your offering.' },
      { field: 'tags', value: 'retail, sales, regions', reasoning: 'Supports discovery.' },
      { field: 'price', value: '999', reasoning: '' },
      { field: 'ownership', value: 'confirmed', reasoning: '' },
    ] });
    render(<SellerListingEditor assistant={assistant} />);
    fireEvent.change(screen.getByLabelText('Give allAI a starting point'), { target: { value: 'Retail sales by region' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask allAI to draft my listing' }));
    await screen.findByText('Here is a draft for your review.');
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Use all allAI suggestions' }));
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Regional retail sales');
    const chips = within(screen.getByRole('list', { name: 'Listing tags' }));
    for (const tag of ['retail', 'sales', 'regions']) expect(chips.getByText(tag)).toBeTruthy();
    expect((screen.getByLabelText('Your price (USD)') as HTMLInputElement).value).toBe('');
    expect(assistant.mock.calls[0][0]).not.toHaveProperty('price');
  });

  it('keeps edits when a request fails and aborts a pending request on leaving', async () => {
    let signal!: AbortSignal;
    const assistant = vi.fn().mockRejectedValueOnce(new Error('failure')).mockImplementationOnce((_request, requestSignal) => { signal = requestSignal; return new Promise(() => {}); });
    const { unmount } = render(<SellerListingEditor assistant={assistant} />);
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'My title' } });
    fireEvent.change(screen.getByLabelText('Give allAI a starting point'), { target: { value: 'Retail sales' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask allAI to draft my listing' }));
    await screen.findByRole('alert');
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('My title');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Ask allAI to draft my listing' })));
    expect(assistant.mock.calls[1][0]).toEqual(assistant.mock.calls[0][0]);
    unmount();
    expect(signal.aborted).toBe(true);
  });
});

  it.each(['0.01', '1.00', '24.99'])('rejects a paid price below the marketplace minimum: %s', async (price) => {
    const save = vi.fn().mockResolvedValue(undefined);
    render(<SellerListingEditor onSave={save} />);
    fireEvent.change(screen.getByLabelText('Your price (USD)'), { target: { value: price } });
    expect(screen.getByRole('alert').textContent).toContain('$25');
    expect((screen.getByRole('button', { name: 'Save private draft' }) as HTMLButtonElement).disabled).toBe(true);
    expect(save).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Your price (USD)'), { target: { value: '25.00' } });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save private draft' }));
    await act(async () => {});
    expect(save.mock.calls[0][0].price).toBe('25.00');
  });

  it('keeps free listings available', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    render(<SellerListingEditor onSave={save} />);
    fireEvent.change(screen.getByLabelText('Your price (USD)'), { target: { value: '0' } });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save private draft' }));
    await act(async () => {});
    expect(save.mock.calls[0][0].price).toBe('0');
  });

it('keeps an over-limit description intact and blocks both save and Next',()=>{
 const onSave=vi.fn(),onNext=vi.fn();
 render(<SellerListingEditor initialContent={{brief:'',title:'Title',description:'x'.repeat(11000),category:'',tags:'',price:'25',license:''}} onSave={onSave} onNext={onNext}/>);
 const field=screen.getByLabelText('Description') as HTMLTextAreaElement;
 expect(field.value).toHaveLength(11000);expect(field.hasAttribute('maxlength')).toBe(false);
 expect(screen.getByText('Shorten the description to 10,000 characters to save.')).toBeTruthy();
 fireEvent.change(field,{target:{value:'😀'.repeat(11000)}});
 const save=screen.getByRole('button',{name:'Save private draft'}) as HTMLButtonElement;
 const next=screen.getByRole('button',{name:'Next: Review →'}) as HTMLButtonElement;
 expect(save.disabled).toBe(true);expect(next.disabled).toBe(true);fireEvent.click(save);fireEvent.click(next);expect(onSave).not.toHaveBeenCalled();expect(onNext).not.toHaveBeenCalled();
 fireEvent.change(field,{target:{value:'😀'.repeat(10000)}});expect(save.disabled).toBe(false);expect(next.disabled).toBe(false);
});
it('renders an allAI description proposal with the listing renderer before acceptance',async()=>{
 const assistant=vi.fn().mockResolvedValue({message:'Suggested',proposals:[{field:'description',value:'# Suggested\n\n**Details** and [link](https://example.com)',reasoning:''}]});
 render(<SellerListingEditor assistant={assistant}/>);
 fireEvent.change(screen.getByLabelText('Give allAI a starting point'),{target:{value:'Data'}});
 fireEvent.click(screen.getByRole('button',{name:'Ask allAI to draft my listing'}));
 expect((await screen.findByRole('heading',{name:'Suggested'})).tagName).toBe('H2');
 expect(screen.queryByRole('link',{name:'link'})).toBeNull();
 expect((screen.getByLabelText('Description') as HTMLTextAreaElement).value).toBe('');
 fireEvent.click(screen.getByRole('button',{name:'Use suggestion'}));
 expect((screen.getByLabelText('Description') as HTMLTextAreaElement).value).toBe('# Suggested\n\n**Details** and [link](https://example.com)');
});

it('keeps partial prices in Workspace and saves a deliberately cleared price as blank', async () => {
  const save = vi.fn().mockResolvedValue(undefined);
  render(<SellerListingEditor onSave={save} />);
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Draft title' } });
  const field = screen.getByLabelText<HTMLInputElement>('Your price (USD)');
  const saveButton = screen.getByRole<HTMLButtonElement>('button', { name: 'Save private draft' });
  for (const value of ['-', '.', '25.', '25e', '25,', '1,000', '1.000,00']) {
    fireEvent.change(field, { target: { value } });
    expect(field.value).toBe(value);
    expect(field.getAttribute('aria-invalid')).toBe('true');
    const guidance = screen.getByRole('alert');
    expect(field.getAttribute('aria-describedby')).toBe(guidance.id);
    expect(guidance.textContent).toContain('Use a dot or comma');
    expect(saveButton.disabled).toBe(true);
    fireEvent.click(saveButton);
    expect(save).not.toHaveBeenCalled();
  }
  fireEvent.change(field, { target: { value: '' } });
  expect(field.value).toBe('');
  expect(field.getAttribute('aria-invalid')).toBe('false');
  fireEvent.click(saveButton);
  await act(async () => {});
  expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ price: '' }), undefined);
});

it.each([undefined, 'false', 'true'])('saves a decimal comma as a dot in Workspace with flag %s', async flag => {
  vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', flag);
  try {
    const save = vi.fn().mockResolvedValue(undefined);
    render(<SellerListingEditor onSave={save} />);
    const field = screen.getByLabelText<HTMLInputElement>('Your price (USD)');
    fireEvent.change(field, {target: {value:'99,50'}});
    fireEvent.click(screen.getByRole('button', {name:'Save private draft'}));
    await act(async () => {});
    expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({price:'99.50'}), undefined);
    expect(field.value).toBe('99,50');
    expect(screen.queryByRole('button', {name:'Save private draft'})).toBeNull();
  } finally { vi.unstubAllEnvs(); }
});

it.each([undefined, 'false', 'true'])('enforces the Workspace maximum and cent precision with flag %s', async flag => {
  vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', flag);
  try {
    const save = vi.fn().mockResolvedValue(undefined);
    render(<SellerListingEditor onSave={save} />);
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Draft title' } });
    const field = screen.getByLabelText<HTMLInputElement>('Your price (USD)');
    const saveButton = screen.getByRole<HTMLButtonElement>('button', { name: 'Save private draft' });
    for (const value of ['1000000.00', '250.001']) {
      fireEvent.change(field, { target: { value } });
      expect(field.value).toBe(value);
      expect(field.getAttribute('aria-invalid')).toBe('true');
      expect(screen.getByRole('alert').textContent).toContain('$999,999.99');
      expect(saveButton.disabled).toBe(true);
      fireEvent.click(saveButton);
      expect(save).not.toHaveBeenCalled();
    }
    fireEvent.change(field, { target: { value: '999999.99' } });
    expect(field.getAttribute('aria-invalid')).toBe('false');
    expect(saveButton.disabled).toBe(false);
    fireEvent.click(saveButton);
    await act(async () => {});
    expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ price: '999999.99' }), undefined);
  } finally { vi.unstubAllEnvs(); }
});

it.each(['0', '249.99'])('preserves %s on private draft save with the public floor enabled', async (price) => {
  vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', 'true');
  try {
    const save = vi.fn().mockResolvedValue(undefined);
    render(<SellerListingEditor onSave={save} />);
    fireEvent.change(screen.getByLabelText('Your price (USD)'), {target: {value:price}});
    expect(screen.getByText(/save this price in a private draft/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', {name:'Save private draft'}));
    await act(async () => {});
    expect(save.mock.calls[0][0].price).toBe(price);
  } finally { vi.unstubAllEnvs(); }
});

describe('allAI review card placement', () => {
  let width = 0;
  let resize: (() => void) | undefined;
  const scroll = vi.fn();
  const originalScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
  beforeEach(() => {
    scroll.mockClear();
    resize = undefined;
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scroll });
    vi.stubGlobal('ResizeObserver', class {
      constructor(private callback: () => void) {}
      observe(target: Element) { if (target.tagName === 'SECTION') resize = this.callback; }
      disconnect() {}
    });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.tagName === 'SECTION' ? width : 0;
    });
  });
  afterEach(() => {
    if (originalScroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalScroll);
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  const fieldBox = (name: string) => screen.getByText(name, { selector: 'label' }).parentElement!;
  const content = { brief: '', title: 'Retail sales', description: 'Weekly sales by region', category: '', tags: '', price: '', license: '' };

  it('keeps the card under the active field when allAI is below the form, so Looks good stays next to it', () => {
    width = 800;
    render(<SellerListingEditor initialContent={content} />);
    const aside = screen.getByRole('complementary', { name: 'allAI listing assistant' });
    expect(screen.getAllByRole('button', { name: 'Looks good' })).toHaveLength(1);
    expect(within(fieldBox('Title')).getByText('Review title with allAI')).toBeTruthy();
    expect(within(aside).queryByText(/Review .* with allAI/)).toBeNull();
    expect(within(aside).getByLabelText('Message allAI about your listing')).toBeTruthy();

    act(() => screen.getByRole('button', { name: 'Looks good' }).focus());
    scroll.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Looks good' }));
    const description = fieldBox('Description');
    const button = within(description).getByRole('button', { name: 'Looks good' });
    expect(screen.getAllByRole('button', { name: 'Looks good' })).toHaveLength(1);
    expect(within(description).getByText('Review description with allAI')).toBeTruthy();
    expect(scroll).toHaveBeenCalledOnce();
    expect(scroll.mock.contexts[0]).toBe(description);
    expect(document.activeElement).toBe(button);

    // The next field is empty: the button is disabled, so focus stays on the card beside it.
    fireEvent.click(button);
    const category = fieldBox('Category');
    expect(within(category).getByText('Review category with allAI')).toBeTruthy();
    expect(document.activeElement).toBe(within(category).getByText('Review category with allAI').parentElement);
    expect(document.activeElement?.getAttribute('tabindex')).toBe('-1');
  });

  it('keeps the card in the allAI panel when it sits beside the form', () => {
    width = 1280;
    render(<SellerListingEditor initialContent={content} />);
    const aside = screen.getByRole('complementary', { name: 'allAI listing assistant' });
    const button = within(aside).getByRole('button', { name: 'Looks good' });
    expect(screen.getAllByRole('button', { name: 'Looks good' })).toHaveLength(1);
    act(() => button.focus());
    fireEvent.click(button);
    expect(within(aside).getByText('Review description with allAI')).toBeTruthy();
    expect(within(fieldBox('Description')).queryByRole('button', { name: 'Looks good' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Looks good' })).toBe(button);
    expect(document.activeElement).toBe(button);
  });

  it('moves the card when the editor is resized across the breakpoint', () => {
    width = 1280;
    render(<SellerListingEditor initialContent={content} />);
    const aside = screen.getByRole('complementary', { name: 'allAI listing assistant' });
    expect(within(aside).getByText('Review title with allAI')).toBeTruthy();
    width = 1000;
    act(() => resize?.());
    expect(within(fieldBox('Title')).getByText('Review title with allAI')).toBeTruthy();
    expect(within(aside).queryByText(/Review .* with allAI/)).toBeNull();
    width = 1040;
    act(() => resize?.());
    expect(within(aside).getByText('Review title with allAI')).toBeTruthy();
  });

  it('keeps keyboard focus on Looks good when a resize moves the card', () => {
    width = 1280;
    render(<SellerListingEditor initialContent={content} />);
    act(() => screen.getByRole('button', { name: 'Looks good' }).focus());
    width = 1000;
    act(() => resize?.());
    expect(document.activeElement).toBe(within(fieldBox('Title')).getByRole('button', { name: 'Looks good' }));
    width = 1280;
    act(() => resize?.());
    const aside = screen.getByRole('complementary', { name: 'allAI listing assistant' });
    expect(document.activeElement).toBe(within(aside).getByRole('button', { name: 'Looks good' }));
    // Focus elsewhere is left alone.
    const title = screen.getByLabelText('Title');
    act(() => title.focus());
    width = 1000;
    act(() => resize?.());
    expect(document.activeElement).toBe(title);
  });

  const cardIn = (name: string) => within(fieldBox(name)).queryByText(`Review ${name.toLowerCase()} with allAI`);
  const press = (name: string, release = true) => {
    const input = screen.getByLabelText(name);
    fireEvent.pointerDown(input);
    act(() => input.focus());
    if (release) fireEvent.pointerUp(input);
    return input;
  };

  it('moves nothing while a lower field is pressed and makes it active on release', () => {
    width = 800;
    const scrollBy = vi.fn();
    vi.stubGlobal('scrollBy', scrollBy);
    render(<SellerListingEditor initialContent={content} />);
    scroll.mockClear();
    const description = press('Description', false);
    expect(document.activeElement).toBe(description);
    expect(cardIn('Title')).toBeTruthy();
    expect(cardIn('Description')).toBeNull();
    expect(scroll).not.toHaveBeenCalled();
    fireEvent.pointerUp(description);
    expect(cardIn('Title')).toBeNull();
    expect(cardIn('Description')).toBeTruthy();
    expect(scroll).toHaveBeenCalledOnce();
    expect(scroll.mock.contexts[0]).toBe(fieldBox('Description'));
    expect(scroll.mock.calls[0][0]).toMatchObject({ block: 'nearest' });
    expect(scrollBy).not.toHaveBeenCalled();
  });

  it('leaves no empty space behind after repeated presses and field buttons', () => {
    width = 800;
    const scrollBy = vi.fn();
    vi.stubGlobal('scrollBy', scrollBy);
    render(<SellerListingEditor initialContent={content} />);
    const names = ['Title', 'Description', 'Category', 'Tags'];
    const onlyCardIn = (name: string) => {
      names.forEach(other => expect(!!cardIn(other)).toBe(other === name));
      names.forEach(other => expect(fieldBox(other).querySelector('div[aria-hidden="true"]')).toBeNull());
    };
    // (a) Description, Tags, Description again, then the field buttons Tags and Description.
    press('Description'); onlyCardIn('Description');
    press('Tags'); onlyCardIn('Tags');
    press('Description'); onlyCardIn('Description');
    const nav = screen.getByRole('navigation', { name: 'Listing fields' });
    fireEvent.click(within(nav).getByRole('button', { name: 'Tags' })); onlyCardIn('Tags');
    fireEvent.click(within(nav).getByRole('button', { name: 'Description' })); onlyCardIn('Description');
    // (b) Down the fields in order from the top.
    for (const name of names) { press(name); onlyCardIn(name); }
    expect(scrollBy).not.toHaveBeenCalled();
  });

  it('does not let a lost release block a later keyboard or mouse change', () => {
    width = 800;
    render(<SellerListingEditor initialContent={content} />);
    // The native Category popup may swallow the release.
    press('Category', false);
    expect(cardIn('Title')).toBeTruthy();
    scroll.mockClear();
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' });
    act(() => screen.getByLabelText('Tags').focus());
    expect(cardIn('Tags')).toBeTruthy();
    expect(scroll).toHaveBeenLastCalledWith(expect.objectContaining({ block: 'nearest' }));
    expect(scroll.mock.contexts.at(-1)).toBe(fieldBox('Tags'));

    // Focus moved by script or assistive technology, without a key, also ends the lost press.
    press('Category', false);
    act(() => screen.getByLabelText('Title').focus());
    expect(cardIn('Title')).toBeTruthy();
    fireEvent.pointerUp(document.body);
    expect(cardIn('Title')).toBeTruthy();

    // A new press replaces the lost one; the card waits for this press's release and goes to its field only.
    press('Category', false);
    const description = press('Description', false);
    expect(cardIn('Title')).toBeTruthy();
    fireEvent.pointerUp(description);
    expect(cardIn('Description')).toBeTruthy();
    expect(cardIn('Category')).toBeNull();

    // Choosing from the popup without a release activates Category.
    const category = press('Category', false);
    fireEvent.change(category, { target: { value: '' } });
    expect(cardIn('Category')).toBeTruthy();

    // A context menu takes the release too.
    press('Title', false);
    fireEvent.contextMenu(screen.getByLabelText('Title'));
    expect(cardIn('Title')).toBeTruthy();
  });

  it('makes the pressed field active when the press is cancelled', () => {
    width = 800;
    render(<SellerListingEditor initialContent={content} />);
    const description = press('Description', false);
    fireEvent.pointerCancel(description);
    expect(cardIn('Description')).toBeTruthy();
    // The press is over: a later release elsewhere changes nothing.
    act(() => screen.getByLabelText('Tags').focus());
    fireEvent.pointerUp(document.body);
    expect(cardIn('Tags')).toBeTruthy();
  });

  it('ignores the change an edited field fires on blur while another field is pressed', () => {
    width = 800;
    render(<SellerListingEditor initialContent={content} />);
    const title = screen.getByLabelText('Title');
    act(() => title.focus());
    fireEvent.change(title, { target: { value: 'Edited title' } });
    const description = screen.getByLabelText('Description');
    fireEvent.pointerDown(description);
    // The edited Title fires its native change as it loses focus, before Description gets focus.
    fireEvent(title, new Event('change', { bubbles: true }));
    act(() => description.focus());
    expect(document.activeElement).toBe(description);
    expect(cardIn('Title')).toBeTruthy();
    expect(cardIn('Description')).toBeNull();
    fireEvent.pointerUp(description);
    expect(cardIn('Title')).toBeNull();
    expect(cardIn('Description')).toBeTruthy();
  });

  it('moves the card at once on keyboard focus', () => {
    width = 800;
    render(<SellerListingEditor initialContent={content} />);
    scroll.mockClear();
    act(() => screen.getByLabelText('Category').focus());
    expect(cardIn('Category')).toBeTruthy();
    expect(scroll).toHaveBeenCalledOnce();
    expect(scroll.mock.contexts[0]).toBe(fieldBox('Category'));
  });

  it('does not move focus later after Looks good on the last field', () => {
    width = 800;
    render(<SellerListingEditor initialContent={{ ...content, tags: 'sales' }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Tags' }));
    const button = within(fieldBox('Tags')).getByRole('button', { name: 'Looks good' });
    act(() => button.focus());
    fireEvent.click(button);
    expect(screen.getByRole('button', { name: 'Tags ✓' }).getAttribute('aria-current')).toBe('step');
    const nav = screen.getByRole('button', { name: 'Title' });
    act(() => nav.focus());
    fireEvent.click(nav);
    expect(document.activeElement).toBe(nav);
  });
});
