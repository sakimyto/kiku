/**
 * Line/column helpers following the LSP convention:
 * `\r\n`, `\n`, and lone `\r` end a line; U+2028 and U+2029 do not; columns count UTF-16 code units.
 */
export function computeLspLineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 13) {
      if (text.charCodeAt(i + 1) === 10) i++;
      starts.push(i + 1);
    } else if (c === 10) {
      starts.push(i + 1);
    }
  }
  return starts;
}

/** 1-based `{ line, col }` for a UTF-16 offset under the LSP line convention. */
export function offsetToLspLineCol(
  lineStarts: readonly number[],
  offset: number
): { line: number; col: number } {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lineStarts[mid]! <= offset) lo = mid + 1;
    else hi = mid - 1;
  }
  const lineIdx = Math.max(0, lo - 1);
  return {
    line: lineIdx + 1,
    col: offset - lineStarts[lineIdx]! + 1,
  };
}

/** Split text into lines under the LSP convention (`\r\n`, `\r`, or `\n`). */
export function splitLspLines(text: string): string[] {
  return text.split(/\r\n|\r|\n/);
}
