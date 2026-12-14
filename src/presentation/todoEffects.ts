const effects = ['leaves', 'rays'] as const;

// The same identifier always produces the same equally weighted treatment.
export function completionEffect(todoId: string) {
  let hash = 0;
  for (const character of todoId) hash = (Math.imul(hash, 31) + character.charCodeAt(0)) >>> 0;
  return effects[hash % effects.length]!;
}
