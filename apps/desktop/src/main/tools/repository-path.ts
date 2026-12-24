// The paths that an agent's tool names inside the run's repository (#36).
// This module is lexical only: it reads no file. It accepts a relative path
// in POSIX form, segment by segment, and refuses every form that could name
// something outside the repository, or another thing than it seems to on one
// of the platforms: an absolute path, a drive letter, a UNC path, a `..` or
// `.` segment, NUL and the other control characters, a backslash, a Windows
// device name, an alternate data stream, and a name that Windows would
// change (a trailing dot or space). The same rules hold on every platform,
// so that a path means the same thing on each.
//
// A hidden name is allowed, so a tool may name `.gitignore` or
// `.github/workflows/ci.yml` (Project Manager decision of 2026-12-07).
// Refused at any depth, for reading and for writing: `.git` and a secret
// path (`SECRET_PATH_RULES`).
//
// The read tools (`read-tools.ts`) then resolve the real path and refuse
// anything that leaves the repository's real root or reaches it through a
// link; this module never decides that alone. Each rule here compares one
// exact lower-cased segment, so a name that the file system resolves to the
// same entry by another spelling passes it: a Windows 8.3 short name
// (`GIT~1`, `ENV~1`) and, on an HFS+ volume, macOS's full case folding
// (`.ſſh`). Those are caught by the identity check of the real path
// (`alias`) in `read-tools.ts`, not here. A write slice cannot lean on that
// check as it stands, because a file that does not exist yet has no real
// path: it has to canonicalise the deepest existing ancestor and run
// `segmentRefusal`, and its own deny list, again over the segments of that
// real path, or `GIT~1/hooks/pre-commit` would be a writable `.git`. That
// deny list is the write slice's own work, not these rules (Project Manager
// decision of 2026-12-08): the write tools refuse a path that executes code
// (`.git/**`, `.githooks/**`, `.husky/**`, `.vscode/tasks.json`,
// `.vscode/launch.json`, `.devcontainer/**`, `.github/workflows/**`,
// `.github/actions/**`, a `package.json`'s script fields, and `.npmrc`), so
// that `repo.write` cannot stand in for `terminal.execute`. These read
// tools leave those paths readable.

/**
 * Why a path is refused, a closed list. The lexical reasons come from
 * `parseRepositoryPath`; `outside`, `alias`, `hard_link`, `changed`,
 * `other_device`, and `unsettled` come from the read tools, after the file
 * system was read.
 *
 * - `not_text`: the path is not a string.
 * - `empty`: the path is empty.
 * - `too_long`: the path is longer than `MAX_REPOSITORY_PATH_LENGTH`, or a
 *   segment longer than `MAX_REPOSITORY_PATH_SEGMENT_LENGTH`.
 * - `nul`: the path holds NUL.
 * - `control`: the path holds another control character.
 * - `backslash`: the path holds a backslash; only `/` separates.
 * - `unc`: the path starts with two slashes, a UNC path.
 * - `absolute`: the path starts with a slash.
 * - `drive`: the path starts with a drive letter and a colon.
 * - `stream`: the path holds a colon elsewhere, which names an alternate
 *   data stream on Windows.
 * - `reserved_character`: the path holds a character that Windows reserves
 *   in names (`<`, `>`, `"`, `|`, `?`, `*`).
 * - `empty_segment`: two slashes in a row, or a slash at the end.
 * - `dot_segment`: a `.` segment, other than the whole path `.`.
 * - `dot_dot`: a `..` segment.
 * - `trailing_dot_space`: a segment that ends with a dot or a space, which
 *   Windows strips, so that `.git.` would name `.git`.
 * - `device_name`: a segment that is a Windows device name, also with an
 *   extension (`con`, `nul.txt`, `com1`, `lpt9`, `conin$`, `clock$`).
 * - `git`: a segment is `.git`, in any case: the repository's Git folder or
 *   file, and everything in it.
 * - `secret_path`: a segment names a secret file, or a folder that holds
 *   secrets (`SECRET_PATH_RULES`): refused for reading and for writing
 *   (Project Manager decision of 2026-12-07).
 * - `outside`: the real path leaves the repository's real root.
 * - `alias`: the real path is not the path itself under the real root: it
 *   passes through a symbolic link or a junction, also one that stays inside
 *   the repository (Project Manager decision of 2026-12-07), or it names its
 *   target in another case or by a short name (default until the Project
 *   Manager decides, #450).
 * - `hard_link`: the file has more than one hard link (Project Manager
 *   decision of 2026-12-07), since another name of it may lie outside.
 * - `changed`: the file or folder changed between its check and its read,
 *   or the repository's folder is no longer the folder that the link
 *   recorded.
 * - `other_device`: the file or a folder on its path lies on another device
 *   than the repository's folder: a mount of another file system inside
 *   the repository (default until the Project Manager decides, #450).
 * - `unsettled`: a folder on the path, or the folder to list, kept changing:
 *   its change time was too recent, or moved during the call, at every
 *   attempt (`READ_TOOL_SETTLING`). Nothing was answered; a later call may
 *   pass.
 */
export const REPOSITORY_PATH_REFUSALS = Object.freeze([
  "not_text",
  "empty",
  "too_long",
  "nul",
  "control",
  "backslash",
  "unc",
  "absolute",
  "drive",
  "stream",
  "reserved_character",
  "empty_segment",
  "dot_segment",
  "dot_dot",
  "trailing_dot_space",
  "device_name",
  "git",
  "secret_path",
  "outside",
  "alias",
  "hard_link",
  "changed",
  "other_device",
  "unsettled",
] as const);
export type RepositoryPathRefusal = (typeof REPOSITORY_PATH_REFUSALS)[number];

/** The longest path that a tool takes, in UTF-16 code units (default, #450). */
export const MAX_REPOSITORY_PATH_LENGTH = 1_024;
/** The longest segment, in UTF-16 code units (default, #450). */
export const MAX_REPOSITORY_PATH_SEGMENT_LENGTH = 255;

/**
 * A path that passed the lexical rules: its segments, none of them empty,
 * `.`, or `..`. The repository's root is `.`, with no segment.
 */
export interface RepositoryPath {
  /** The path as the tool got it, which an answer may repeat. */
  readonly text: string;
  readonly segments: readonly string[];
}

export type RepositoryPathParse =
  | { readonly ok: true; readonly path: RepositoryPath }
  | { readonly ok: false; readonly reason: RepositoryPathRefusal };

const NUL = "\u0000";

/**
 * Whether the text holds a control character other than NUL: the other C0
 * controls, DEL, and the C1 controls.
 */
function hasControlCharacter(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if ((code > 0x00 && code < 0x20) || (code >= 0x7f && code <= 0x9f)) {
      return true;
    }
  }
  return false;
}

const RESERVED = /[<>"|?*]/u;
const DRIVE = /^[A-Za-z]:/u;
/**
 * The Windows device names, with or without an extension, in any case;
 * the superscript digits count as digits for `COM` and `LPT`.
 */
const DEVICE_NAME =
  /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$|clock\$)(?:\..*)?$/iu;

function refused(reason: RepositoryPathRefusal): RepositoryPathParse {
  return Object.freeze({ ok: false, reason });
}

/**
 * The names that make a path a secret path, one closed list (Project Manager
 * decision of 2026-12-07; the list itself is a default until the Project
 * Manager decides, #450). Every rule reads one segment of the path, so a secret
 * name refuses the entry itself and, when it is a folder, everything under
 * it: `.ssh` and `.ssh/id_rsa` alike. Each is compared in lower case,
 * because Windows and macOS name files without regard to case by default, so
 * `.ENV` and `.Env` must be refused as well.
 *
 * The list is closed and errs on the side of refusing: it names the files
 * that commonly hold a credential, not every file that could. It is not a
 * search for secrets in a file's content.
 *
 * - `names`: the whole name, a credential file of a tool (`.npmrc`,
 *   `.netrc`, `_netrc`, `.pgpass`, `.htpasswd`, `.git-credentials`,
 *   `.pypirc`, `.dockercfg`, `credentials`), and the folders of a tool's
 *   own keys and credentials, which a repository may hold a copy of
 *   (`.aws`, `.ssh`, `.gnupg`, `.docker`, `.kube`, `.cargo`, `.m2`,
 *   `.gem`, `.azure`). `.git-credentials` is named here, not caught by the
 *   `.git` rule, which matches `.git` exactly. The folders carry the file
 *   that each tool writes today, where the legacy name above no longer
 *   holds the credential: `.docker/config.json` (the registry logins in
 *   `auths.<registry>.auth`, which replaced `.dockercfg`), `.kube/config`
 *   (a client key or a token), `.cargo/credentials.toml` (the registry
 *   token), `.m2/settings.xml`, `.gem/credentials`, and `.azure` (the
 *   access tokens of the Azure CLI).
 * - `extensions`: the name ends with this, a private key, a certificate
 *   bundle with its key, a key store, a password database, or a Terraform
 *   state (`.tfstate` and `.tfstate.backup`, which keep a provider's
 *   password in clear text; the backup needs its own ending, since it does
 *   not end with `.tfstate`). `.cer` and `.crt`, which hold a certificate
 *   without its key, are not refused.
 * - `prefixes`: the name starts with this: the usual names of an SSH key.
 *   The public key (`id_rsa.pub`) is refused with it, which keeps the rule
 *   one comparison and costs nothing an agent needs.
 * - `stems`: the name is this with any extension, since the name, not the
 *   format, says what the file holds: `credentials.json`,
 *   `credentials.toml`, `credentials.yml`, and the like are all refused.
 *   `credentials` with no extension is in `names`.
 * - `environmentFile`: `.env` itself and every name that starts with
 *   `.env` is secret, except exactly these names, the examples that a
 *   repository publishes on purpose. The class is `.env*`, not `.env.*`:
 *   `.envrc`, which direnv reads to export secrets into a shell, and names
 *   such as `.env-production` and `.env_local` hold the same thing as
 *   `.env.production`.
 */
export const SECRET_PATH_RULES = Object.freeze({
  names: Object.freeze([
    ".npmrc",
    ".netrc",
    "_netrc",
    ".pgpass",
    ".htpasswd",
    ".git-credentials",
    ".pypirc",
    ".dockercfg",
    "credentials",
    ".aws",
    ".ssh",
    ".gnupg",
    ".docker",
    ".kube",
    ".cargo",
    ".m2",
    ".gem",
    ".azure",
  ] as const),
  extensions: Object.freeze([
    ".pem",
    ".key",
    ".p8",
    ".p12",
    ".pfx",
    ".keystore",
    ".jks",
    ".ppk",
    ".kdbx",
    ".tfstate",
    ".tfstate.backup",
  ] as const),
  prefixes: Object.freeze([
    "id_rsa",
    "id_dsa",
    "id_ecdsa",
    "id_ed25519",
  ] as const),
  stems: Object.freeze(["credentials"] as const),
  environmentFile: Object.freeze({
    name: ".env",
    allowed: Object.freeze([".env.example", ".env.sample"] as const),
  }),
});

/** Whether one segment names a secret file or a folder of secrets. */
function isSecretSegment(segment: string): boolean {
  const name = segment.toLowerCase();
  const { names, extensions, prefixes, stems, environmentFile } =
    SECRET_PATH_RULES;
  if (names.includes(name as (typeof names)[number])) {
    return true;
  }
  if (extensions.some((extension) => name.endsWith(extension))) {
    return true;
  }
  if (prefixes.some((prefix) => name.startsWith(prefix))) {
    return true;
  }
  if (stems.some((stem) => name.startsWith(`${stem}.`))) {
    return true;
  }
  return (
    name.startsWith(environmentFile.name) &&
    !environmentFile.allowed.includes(
      name as (typeof environmentFile.allowed)[number],
    )
  );
}

/**
 * Why one segment of a path is refused, or null. The same rules decide
 * which names of a folder a listing shows, so that every name it shows can
 * be named again in a path.
 */
export function segmentRefusal(segment: string): RepositoryPathRefusal | null {
  if (segment === "") {
    return "empty_segment";
  }
  if (segment.length > MAX_REPOSITORY_PATH_SEGMENT_LENGTH) {
    return "too_long";
  }
  if (segment.includes(NUL)) {
    return "nul";
  }
  if (hasControlCharacter(segment)) {
    return "control";
  }
  if (segment.includes("\\")) {
    return "backslash";
  }
  if (segment.includes(":")) {
    return "stream";
  }
  if (RESERVED.test(segment)) {
    return "reserved_character";
  }
  if (segment === ".") {
    return "dot_segment";
  }
  if (segment === "..") {
    return "dot_dot";
  }
  if (segment.endsWith(".") || segment.endsWith(" ")) {
    return "trailing_dot_space";
  }
  if (DEVICE_NAME.test(segment)) {
    return "device_name";
  }
  if (segment.toLowerCase() === ".git") {
    return "git";
  }
  if (isSecretSegment(segment)) {
    return "secret_path";
  }
  return null;
}

/**
 * Parses a path that a tool got, by the lexical rules above: first the
 * rules of the whole path, then `segmentRefusal` for each segment between
 * the slashes. The whole path `.` is the repository's root. It never
 * throws.
 */
export function parseRepositoryPath(value: unknown): RepositoryPathParse {
  if (typeof value !== "string") {
    return refused("not_text");
  }
  if (value === "") {
    return refused("empty");
  }
  if (value.length > MAX_REPOSITORY_PATH_LENGTH) {
    return refused("too_long");
  }
  if (value.startsWith("//")) {
    return refused("unc");
  }
  if (value.startsWith("/")) {
    return refused("absolute");
  }
  if (DRIVE.test(value)) {
    return refused("drive");
  }
  if (value === ".") {
    return Object.freeze({
      ok: true,
      path: Object.freeze({ text: value, segments: Object.freeze([]) }),
    });
  }
  const segments = value.split("/");
  for (const segment of segments) {
    const reason = segmentRefusal(segment);
    if (reason !== null) {
      return refused(reason);
    }
  }
  return Object.freeze({
    ok: true,
    path: Object.freeze({ text: value, segments: Object.freeze(segments) }),
  });
}
