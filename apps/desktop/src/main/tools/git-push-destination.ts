// The destination of a push (#36): the remote's name and the branch ref that
// `git_push` (`git-tools.ts`) updates, as the push takes them from the
// branch's upstream configuration (Project Manager decision of 2026-12-07:
// a push goes only to the branch's upstream) and as the record of its
// action holds them (Project Manager decision of 2026-12-23 on #36: the
// record names the remote and the ref, and never the remote's URL). The
// rules live in a module of their own, as the refusals of the Git tools do
// (`git-refusals.ts`), so that the recorder (`permissions/file-recorder.ts`)
// holds a record's destination to exactly the rules that the push holds its
// upstream to, without importing the Git tools: a destination that the push
// takes is one that its record holds, and the record holds no destination
// that the push would not take.
//
// Both rules admit ASCII letters, digits, and a few marks only, so a remote's
// name is at most 100 characters and a ref at most 241, as many bytes of
// UTF-8. Neither holds a character that a reader would not see
// (`isInvisibleCharacter` of `permissions/tool-action-record.ts`), a `<`, or
// a character that JSON escapes, so a record writes a destination whole and
// as it is: it is never cut and never escaped. A remote or a ref outside the
// rules, a longer one included, is refused by the push (`no_upstream`)
// before anything is recorded or pushed, and by the recorder
// (`record_invalid`).

/** A remote's name, as a push may name it on the command line. */
export const REMOTE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._/-]{0,99}$/;

/**
 * A full ref under `refs/heads/`, which is the only kind a push of these
 * tools names: as `branch.<name>.merge` holds it, and as the push builds it
 * from the current branch. A ref outside `refs/heads/` is not a branch, so
 * `refs/tags/v1`, which would move a tag, is no upstream here.
 */
const BRANCH_REF = /^refs\/heads\/[A-Za-z0-9@._\-/]{1,230}$/;

/**
 * Whether the text is a full ref of a branch that Git would also accept.
 * `BRANCH_REF` holds the shape; the spellings below are the ones Git
 * refuses late, in the transport or in the remote, where this push would
 * already have run: a `..` anywhere, a component that begins or ends with a
 * dot, one that ends with `.lock`, an `@{` sequence, a component that is
 * the single character `@`, and an empty component (`//` or a trailing
 * slash).
 */
export function isBranchRef(ref: string): boolean {
  if (!BRANCH_REF.test(ref) || ref.includes("..") || ref.includes("@{")) {
    return false;
  }
  return ref
    .slice("refs/heads/".length)
    .split("/")
    .every(
      (part) =>
        part !== "" &&
        part !== "@" &&
        !part.startsWith(".") &&
        !part.endsWith(".") &&
        !part.endsWith(".lock"),
    );
}

/**
 * Whether a remote's name and a ref are a destination that a push takes: a
 * name of `REMOTE_NAME` and a branch ref of `isBranchRef`.
 */
export function isPushDestination(remote: string, ref: string): boolean {
  return REMOTE_NAME.test(remote) && isBranchRef(ref);
}
