// The numbers of repeated names that the renderer's screens and the main
// process's own dialog of a link share. This module imports nothing, so the
// renderer may import its values.

/**
 * What to call each of `items`, by its ID. A name that repeats gets a
 * number in the order of `items`, "web (1)" and "web (2)"; every other name
 * stays as it is. A number that would read like the name of another item is
 * left out: beside a repository named "web (1)", two named "web" are
 * "web (2)" and "web (3)". So no two items read the same, and a name shown
 * without a number of ours is exactly the item's name.
 *
 * The numbers follow the list, so one can move to another item when the
 * list changes; what the person confirmed must then be shown again.
 */
export function numberedNames(
  items: readonly { readonly id: string; readonly name: string }[],
): ReadonlyMap<string, string> {
  const counts = new Map<string, number>();
  for (const { name } of items) {
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const numbers = new Map<string, number>();
  const labels = new Map<string, string>();
  for (const { id, name } of items) {
    let label = name;
    if ((counts.get(name) ?? 0) > 1) {
      let number = numbers.get(name) ?? 0;
      do {
        number += 1;
        label = `${name} (${String(number)})`;
      } while (counts.has(label));
      numbers.set(name, number);
    }
    labels.set(id, label);
  }
  return labels;
}
