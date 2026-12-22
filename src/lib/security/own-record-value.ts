/**
 * Read only own data properties from trusted allowlist records. Inherited keys
 * and accessor properties are rejected so names such as "constructor" and
 * "__proto__" cannot be mistaken for configured values.
 */
export function getOwnRecordValue<T>(
  record: Readonly<Record<string, T>>,
  key: string,
): T | undefined {
  const descriptor = Object.getOwnPropertyDescriptor(record, key);
  if (!descriptor || !Object.hasOwn(descriptor, 'value')) return undefined;
  return descriptor.value as T;
}
