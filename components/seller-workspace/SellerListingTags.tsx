import GrowingTextarea from './GrowingTextarea';

const separators = /[,;\r\n]/;
const limitHint = 'Tags can be up to 40 characters — split long phrases into separate tags';

export function parseSellerTags(value: string) {
  const tags = new Map<string, string>();
  for (const part of value.split(separators)) {
    const tag = part.trim();
    const key = tag.toLowerCase();
    if (tag && !tags.has(key)) tags.set(key, tag);
  }
  return [...tags.values()];
}

export function tagTooLong(tag: string) {
  return [...tag].length > 40;
}

export default function SellerListingTags({ id, tags, input, onInput, onTags, onFocus, className, tooManyCharacters }: {
  id: string;
  tags: string[];
  input: string;
  onInput: (input: string) => void;
  onTags: (tags: string[]) => void;
  onFocus: () => void;
  className: string;
  tooManyCharacters: boolean;
}) {
  const overlong = tags.some(tagTooLong) || tagTooLong(input.trim());
  const hintId = `${id}-hint`;
  const commit = (text: string) => {
    onTags(parseSellerTags([...tags, text].join(',')));
    onInput('');
  };

  return (
    <>
      {tags.length > 0 && (
        <ul aria-label="Listing tags" className="mt-2 flex flex-wrap gap-2">
          {tags.map(tag => (
            <li key={tag} className={`inline-flex min-w-0 max-w-[200px] items-center gap-2 rounded-full px-3 py-1 text-xs ${tagTooLong(tag) ? 'bg-amber-100 text-amber-950' : 'bg-indigo-50 text-indigo-900'}`}>
              <span title={tag} className="truncate whitespace-nowrap">{tag}</span>
              <button type="button" className="shrink-0 hover:text-indigo-600" aria-label={`Remove tag ${tag}`}
                onClick={() => onTags(tags.filter(item => item !== tag))}>×</button>
            </li>
          ))}
        </ul>
      )}
      <GrowingTextarea id={id} value={input} onFocus={onFocus} className={className}
        aria-invalid={overlong || tooManyCharacters} aria-describedby={hintId}
        onChange={event => {
          const text = event.currentTarget.value;
          if (separators.test(text) && !(event.nativeEvent as InputEvent).isComposing) commit(text);
          else onInput(text);
        }}
        onBlur={() => { if (input) commit(input); }}
        onKeyDown={event => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
          event.preventDefault();
          commit(input);
        }}
        onPaste={event => {
          const text = event.clipboardData.getData('text/plain');
          if (!text) return;
          event.preventDefault();
          const { selectionStart, selectionEnd } = event.currentTarget;
          commit(input.slice(0, selectionStart) + text + input.slice(selectionEnd));
        }}
      />
      <div id={hintId} className="mt-2 space-y-1 text-xs">
        <p className="text-gray-500">Separate tags with commas, semicolons or new lines.</p>
        <p className={overlong ? 'font-medium text-amber-900' : 'text-gray-500'}>{limitHint}</p>
        <div aria-live="polite">
          {overlong && <p className="font-medium text-amber-900">Shorten or remove tags over the limit to save.</p>}
        </div>
        {tooManyCharacters && <p className="font-medium text-amber-900">Shorten your tags to 1,000 characters in total.</p>}
      </div>
    </>
  );
}
