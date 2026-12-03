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
  const contents = sections.map(section => [
    { text: section.heading, resume: section.resume }, ...section.lines,
  ]);
  const full = contents.map(lines => lines.map(line => line.text).join("\n")).join("\n");
  if (full.length <= maxChars) return full;

  const budget = Math.max(0, maxChars - sections.length + 1);
  const share = Math.floor(budget / sections.length);
  const sizes = contents.map(lines => lines.map(line => line.text).join("\n").length);
  const allocations = sizes.map(size => Math.min(size, share));
  let remaining = budget - allocations.reduce((sum, size) => sum + size, 0);
  for (let index = 0; index < allocations.length; index++) {
    const extra = Math.min(remaining, sizes[index]! - allocations[index]!);
    allocations[index]! += extra;
    remaining -= extra;
  }
  return contents.map((lines, index) => formatSection(lines, allocations[index]!)).join("\n").slice(0, maxChars);
}

function formatSection(lines: OutputLine[], maxChars: number): string {
  const lengths = [0];
  for (const line of lines) {
    lengths.push(lengths[lengths.length - 1]! + (lengths.length > 1 ? 1 : 0) + line.text.length);
  }
  if (lengths[lines.length]! <= maxChars) return lines.map(line => line.text).join("\n");
  let count = 0;
  while (count < lines.length && lengths[count + 1]! <= maxChars) count++;
  while (count >= 0) {
    const line = lines[count]!;
    const marker = `[Truncated; resume ${line.resume}]`;
    if (lengths[count]! + (count > 0 ? 1 : 0) + marker.length <= maxChars) {
      const prefix = lines.slice(0, count).map(item => item.text).join("\n");
      return `${prefix}${prefix ? "\n" : ""}${marker}`;
    }
    if (count === 0) return marker.slice(0, maxChars);
    count--;
  }
  return "";
}
