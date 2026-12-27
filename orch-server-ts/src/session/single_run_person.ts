// Null represents an unresolved person, not a session-only parent hop.
export function singleRunPerson(people: readonly (string | null)[]) {
  const [first] = people;
  return first && people.every(id => id === first) ? first : null;
}

export const EXTERNAL_DELIVERY_SOURCES = ["external", "external_mcp"];

export function atomAttributionNextTurn(
  source: string | undefined,
  hasSender: boolean,
  runPeople: readonly (string | null)[],
) {
  if (source && EXTERNAL_DELIVERY_SOURCES.includes(source)) return true;
  if (hasSender) return singleRunPerson(runPeople) === null;
  return source === "user_message";
}
