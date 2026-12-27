// Null represents an unresolved person, not a session-only parent hop.
export function singleRunPerson(people: readonly (string | null)[]) {
  const [first] = people;
  return first && people.every(id => id === first) ? first : null;
}

export const EXTERNAL_DELIVERY_SOURCES = ["external", "external_mcp"];

export async function atomAttributionNextTurn(
  source: string | undefined,
  hasSender: boolean,
  runPeople: readonly (string | null)[],
  readPeopleWithoutDelivery: () => Promise<readonly (string | null)[]>,
) {
  const external = source !== undefined && EXTERNAL_DELIVERY_SOURCES.includes(source);
  const losesAttribution = hasSender ? singleRunPerson(runPeople) === null : source === "user_message";
  if (!external && !losesAttribution) return false;
  // Atom is already unavailable when the run lacks a confirmed person.
  return singleRunPerson(hasSender ? await readPeopleWithoutDelivery() : runPeople) !== null;
}
