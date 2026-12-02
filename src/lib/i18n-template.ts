export interface TranslationTemplate {
  key: string;
  names: string[];
  parts: string[];
}

/** Build a safe literal-template matcher from a translation containing {placeholders}. */
export function createTranslationTemplate(key: string, source: string): TranslationTemplate | null {
  const names = [...source.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((match) => match[1]);
  if (!names.length) return null;

  return {
    key,
    names,
    parts: source.split(/\{[a-zA-Z0-9_]+\}/g),
  };
}

/**
 * Match an exact UI message while allowing placeholder values to vary.
 * Literal separators are matched in order; no regular expression is built
 * from the message, so punctuation and user-provided values cannot alter it.
 */
export function matchTranslationTemplate(
  value: string,
  template: TranslationTemplate,
): Record<string, string> | null {
  const captured: Record<string, string> = {};
  const capture = (name: string, value: string) => {
    Object.defineProperty(captured, name, {
      configurable: true,
      enumerable: true,
      value,
      writable: true,
    });
  };
  let cursor = 0;

  for (let index = 0; index < template.names.length; index += 1) {
    const prefix = template.parts[index] ?? '';
    if (!value.startsWith(prefix, cursor)) return null;
    cursor += prefix.length;

    const suffix = template.parts[index + 1] ?? '';
    if (suffix.length === 0) {
      capture(template.names[index], value.slice(cursor));
      cursor = value.length;
      continue;
    }

    const end = value.indexOf(suffix, cursor);
    if (end < 0) return null;
    capture(template.names[index], value.slice(cursor, end));
    cursor = end;
  }

  const trailing = template.parts[template.names.length] ?? '';
  if (!value.startsWith(trailing, cursor)) return null;
  cursor += trailing.length;

  return cursor === value.length ? captured : null;
}
