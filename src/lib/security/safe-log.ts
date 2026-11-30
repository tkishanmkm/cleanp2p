/** Return only a stable error class or validated machine code for operational logs. */
export function safeErrorLabel(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && (/^[0-9A-Z]{5}$/.test(code) || /^PGRST[0-9]{3}$/.test(code) || /^UNKNOWN$/.test(code) || /^[A-Z][A-Z0-9]{0,15}_[A-Z0-9_]{1,24}$/.test(code))) return code;
  }
  if (error instanceof Error) {
    const name = error.name;
    return /^(Error|TypeError|RangeError|ReferenceError|SyntaxError|URIError|EvalError|AggregateError|[A-Z][A-Za-z0-9]{0,40}Error)$/.test(name) ? name : 'Error';
  }
  return 'UNKNOWN';
}
