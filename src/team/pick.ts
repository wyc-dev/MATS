// ─── An entry by a name that is only known while the program runs ───
// `list[name]` would find more than was written into the list: also what
// JavaScript gives to every object, and from there everything a program can do.
// The files an upgrade may change read their lists with this (upgrade/inspect.ts).

export function pick<List extends object, Name extends keyof List>(list: List, name: Name): List[Name] {
  if (!Object.prototype.propertyIsEnumerable.call(list, name)) throw new Error(`"${String(name)}" is not in this list`);
  return list[name];
}
