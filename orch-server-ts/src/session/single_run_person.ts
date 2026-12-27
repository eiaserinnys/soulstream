// Null represents an unresolved person, not a session-only parent hop.
export function singleRunPerson(people: readonly (string | null)[]) {
  const [first] = people;
  return first && people.every(id => id === first) ? first : null;
}
