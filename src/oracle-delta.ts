export function violationDelta(previous: readonly string[], current: readonly string[]) {
  const before = new Set(previous);
  const after = new Set(current);
  return {
    fixed: previous.filter(id => !after.has(id)),
    remaining: current.filter(id => before.has(id)),
    newlyIntroduced: current.filter(id => !before.has(id)),
  };
}
