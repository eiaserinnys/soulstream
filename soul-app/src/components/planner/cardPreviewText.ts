export function cardPreviewText(markdown: string, collapsePlainBlankLines = false): string {
  const plain = markdown
    .replace(/^[ \t]*(?:`{3,}|~{3,})[^\r\n]*$/gm, '')
    .replace(/^[ \t]*(?:>[ \t]*)+/gm, '')
    .replace(/^[ \t]*(?:#{1,6}|[-+*]|\d+[.)])[ \t]+/gm, '')
    .replace(/!?\[([^\]\r\n]*)\]\((?:[^()\r\n]|\([^()\r\n]*\))*\)/g, '$1')
    .replace(/(^|[ \t([{"'“‘])(\*{1,3}|_{1,3})(\S(?:.*?\S)?)\2(?![*_])/gm, '$1$3')
    .replace(/(`+)([^`\r\n]+)\1/g, '$2');

  return plain === markdown && !collapsePlainBlankLines ? markdown : plain.split(/\r?\n/).filter(line => line.trim()).join('\n');
}
