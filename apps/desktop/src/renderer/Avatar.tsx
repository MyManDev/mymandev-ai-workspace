import type { ChatMessageView } from "../shared/ipc-contract.ts";
import { initials } from "./name-mark.ts";

/**
 * The first letters of a name, before a message or in a list: a circle for a
 * person and a square for an agent. The name itself always stands beside it,
 * so a screen reader does not read it.
 */
export function Avatar({
  name,
  kind,
}: {
  readonly name: string;
  readonly kind?: ChatMessageView["authorKind"] | undefined;
}) {
  return (
    <span className="avatar" data-kind={kind} aria-hidden="true">
      {initials(name)}
    </span>
  );
}
