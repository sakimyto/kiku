const FORBIDDEN_KEYS = new Set(["__proto__", "prototype", "constructor"]);

export function safeTokenKey(key: string): boolean {
  return !FORBIDDEN_KEYS.has(key);
}
