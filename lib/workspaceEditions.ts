export const workspaceEditionsEnabled = () => process.env.NEXT_PUBLIC_WORKSPACE_EDITIONS_ENABLED === 'true';

export interface Edition {
  edition_name: string;
  whats_changed: string;
}

export function validEditionName(name: string) {
  return /^[a-zA-Z0-9][a-zA-Z0-9 ._-]{0,31}$/.test(name) &&
    !/^(?:redacted|[a-f0-9]{32})$/i.test(name);
}

export function validEditionNote(note: string) {
  return !!note.trim() && !note.includes('\0') && [...note].length <= 2000;
}

export function isEdition(value: unknown): value is Edition {
  if (!value || typeof value !== 'object') return false;
  const { edition_name, whats_changed } = value as Edition;
  return typeof edition_name === 'string' && edition_name === edition_name.trim() &&
    validEditionName(edition_name) && typeof whats_changed === 'string' && validEditionNote(whats_changed);
}

export function realVersionName(label?: string | null) {
  const name = label?.trim();
  return name && !/^(?:redacted|[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.test(name)
    ? name : undefined;
}
