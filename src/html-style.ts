/** HTML treats inline CSS as raw text. Escape tag-like text before interpolating it into a style element. */
export function escapeStyleText(css: string): string {
  return css.replace(/<(?=\/?(?:style|script)\b)/gi, "\\3c ");
}
