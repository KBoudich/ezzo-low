/**
 * SST's own descriptions arrive as markdown: `code` ticks and [text](url) links. The designer shows
 * them as plain text (hover titles, the component panel), so the markup is dropped and the words kept.
 */
export function plainText(text: string | undefined): string {
  return (text ?? "")
    .replace(/\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, "$1")
    .replace(/`+/g, "")
    .replace(/[ \t]+/g, " ")
    .trim();
}
