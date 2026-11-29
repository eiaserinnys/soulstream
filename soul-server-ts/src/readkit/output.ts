export interface OutputLine {
  text: string;
  resume: string;
}

export interface OutputSection {
  heading: string;
  resume: string;
  lines: OutputLine[];
}

export function formatOutput(sections: OutputSection[], maxChars: number): string {
  const lines = sections.flatMap((section, index) => [
    { text: section.heading, resume: section.resume, index },
    ...section.lines.map(line => ({ ...line, index })),
  ]);
  const full = lines.map(line => line.text).join("\n");
  if (full.length <= maxChars) return full;
  const lengths = [0];
  for (const line of lines) {
    lengths.push(lengths[lengths.length - 1]! + (lengths.length > 1 ? 1 : 0) + line.text.length);
  }
  let count = 0;
  while (count < lines.length && lengths[count + 1]! <= maxChars) count++;
  while (count >= 0) {
    const line = lines[count]!;
    const later = line.index + 1 < sections.length
      ? `; later items ${line.index + 2}-${sections.length} remain` : "";
    const marker = `[Truncated; resume ${line.resume}${later}]`;
    if (lengths[count]! + (count > 0 ? 1 : 0) + marker.length <= maxChars) {
      const prefix = lines.slice(0, count).map(item => item.text).join("\n");
      return `${prefix}${prefix ? "\n" : ""}${marker}`;
    }
    if (count === 0) return marker.slice(0, maxChars);
    count--;
  }
  return "";
}
