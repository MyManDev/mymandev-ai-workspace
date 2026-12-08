import { expect, test } from "vitest";
import {
  MAX_REPOSITORY_PATH_LENGTH,
  MAX_REPOSITORY_PATH_SEGMENT_LENGTH,
  parseRepositoryPath,
  REPOSITORY_PATH_REFUSALS,
  type RepositoryPathRefusal,
  SECRET_PATH_RULES,
  segmentRefusal,
} from "./repository-path.ts";

test("relative POSIX paths are accepted with their segments, and . is the root", () => {
  expect(parseRepositoryPath(".")).toEqual({
    ok: true,
    path: { text: ".", segments: [] },
  });
  for (const [text, segments] of [
    ["README.md", ["README.md"]],
    ["src/main/index.ts", ["src", "main", "index.ts"]],
    ["a b/c-d_e.f", ["a b", "c-d_e.f"]],
    ["docs/über.md", ["docs", "über.md"]],
    ["console.ts", ["console.ts"]],
    ["com10", ["com10"]],
    ["git/x", ["git", "x"]],
    ["a.git/x", ["a.git", "x"]],
    // A hidden name is allowed (Project Manager decision of 2026-12-07).
    [".gitignore", [".gitignore"]],
    [".github/workflows/ci.yml", [".github", "workflows", "ci.yml"]],
    [".config/app/settings.json", [".config", "app", "settings.json"]],
    ["src/.hidden/a.ts", ["src", ".hidden", "a.ts"]],
    // Named like a secret, but not one of the secret names.
    [".env.example", [".env.example"]],
    [".env.sample", [".env.sample"]],
    ["docs/.ENV.EXAMPLE", ["docs", ".ENV.EXAMPLE"]],
    ["environment.ts", ["environment.ts"]],
    // The environment class needs the leading dot of `.env`.
    ["envrc", ["envrc"]],
    ["src/envs/production.ts", ["src", "envs", "production.ts"]],
    ["keys.ts", ["keys.ts"]],
    ["src/identity.ts", ["src", "identity.ts"]],
    ["terraform.tf", ["terraform.tf"]],
    ["state.json", ["state.json"]],
    // `credentials` is refused with an extension, not as a prefix.
    ["credentials-store.ts", ["credentials-store.ts"]],
    ["src/credentialsStore.ts", ["src", "credentialsStore.ts"]],
    // A certificate without its key is not a secret.
    ["certs/server.crt", ["certs", "server.crt"]],
    ["certs/server.cer", ["certs", "server.cer"]],
  ] as const) {
    expect(parseRepositoryPath(text), text).toEqual({
      ok: true,
      path: { text, segments },
    });
  }
});

/** Each input with the one reason that refuses it first. */
const REFUSED: readonly (readonly [unknown, RepositoryPathRefusal])[] = [
  [7, "not_text"],
  [null, "not_text"],
  [undefined, "not_text"],
  [["a"], "not_text"],
  ["", "empty"],
  ["a".repeat(MAX_REPOSITORY_PATH_LENGTH + 1), "too_long"],
  // Short segments: only the bound of the whole path refuses it.
  [`${"a/".repeat(MAX_REPOSITORY_PATH_LENGTH / 2)}a`, "too_long"],
  [`a/${"b".repeat(MAX_REPOSITORY_PATH_SEGMENT_LENGTH + 1)}`, "too_long"],
  ["a\u0000b", "nul"],
  ["src/a\u0000", "nul"],
  ["a\nb", "control"],
  ["a\u001bb", "control"],
  ["a\u007fb", "control"],
  ["a\u0085b", "control"],
  ["a\\b", "backslash"],
  ["\\\\server\\share\\file", "backslash"],
  ["..\\secret", "backslash"],
  ["//server/share/file", "unc"],
  ["//?/C:/Windows", "unc"],
  ["/etc/passwd", "absolute"],
  ["/", "absolute"],
  ["C:/Windows/win.ini", "drive"],
  ["c:secret", "drive"],
  ["Z:", "drive"],
  ["file.txt:hidden", "stream"],
  ["src/file.txt::$DATA", "stream"],
  ["a<b", "reserved_character"],
  ["a>b", "reserved_character"],
  ['a"b', "reserved_character"],
  ["a|b", "reserved_character"],
  ["a?b", "reserved_character"],
  ["src/*", "reserved_character"],
  ["a//b", "empty_segment"],
  ["src/", "empty_segment"],
  ["./src", "dot_segment"],
  ["src/./a", "dot_segment"],
  ["src/.", "dot_segment"],
  ["..", "dot_dot"],
  ["../outside", "dot_dot"],
  ["src/../../outside", "dot_dot"],
  ["src/..", "dot_dot"],
  ["file.", "trailing_dot_space"],
  ["file ", "trailing_dot_space"],
  [".git.", "trailing_dot_space"],
  [".git ", "trailing_dot_space"],
  ["...", "trailing_dot_space"],
  ["con", "device_name"],
  ["CON", "device_name"],
  ["src/nul.txt", "device_name"],
  ["aux.tar.gz", "device_name"],
  ["prn", "device_name"],
  ["com1", "device_name"],
  ["LPT9.log", "device_name"],
  ["com\u00b9", "device_name"],
  ["lpt\u00b3", "device_name"],
  ["conin$", "device_name"],
  ["CONOUT$", "device_name"],
  ["clock$", "device_name"],
  [".git", "git"],
  [".git/config", "git"],
  [".GIT/HEAD", "git"],
  ["sub/.Git/objects", "git"],
  // Every class of the secret list, at the top level and at depth, in any
  // case (Project Manager decision of 2026-12-07).
  [".env", "secret_path"],
  [".ENV", "secret_path"],
  [".env.local", "secret_path"],
  ["apps/api/.env.production", "secret_path"],
  [".env.example.local", "secret_path"],
  // The class is `.env*`, not `.env.*`: a name that starts with `.env` and
  // holds no dot after it is secret too.
  [".envrc", "secret_path"],
  [".ENVRC", "secret_path"],
  ["apps/api/.envrc", "secret_path"],
  [".env-production", "secret_path"],
  [".env_local", "secret_path"],
  ["server.pem", "secret_path"],
  ["certs/private.KEY", "secret_path"],
  ["bundle.p12", "secret_path"],
  ["bundle.pfx", "secret_path"],
  ["android/release.keystore", "secret_path"],
  ["android/release.jks", "secret_path"],
  ["putty.ppk", "secret_path"],
  ["vault.kdbx", "secret_path"],
  ["id_rsa", "secret_path"],
  ["keys/id_rsa.pub", "secret_path"],
  ["id_dsa", "secret_path"],
  ["id_ecdsa_sk", "secret_path"],
  ["id_ed25519", "secret_path"],
  [".npmrc", "secret_path"],
  [".git-credentials", "secret_path"],
  [".pypirc", "secret_path"],
  [".dockercfg", "secret_path"],
  ["apple/auth.p8", "secret_path"],
  ["tools/.netrc", "secret_path"],
  ["_netrc", "secret_path"],
  [".pgpass", "secret_path"],
  [".htpasswd", "secret_path"],
  ["credentials", "secret_path"],
  // `credentials` with any extension, not only `.json`.
  ["credentials.json", "secret_path"],
  ["credentials.toml", "secret_path"],
  ["credentials.yml", "secret_path"],
  ["credentials.md", "secret_path"],
  ["src/credentials.JSON", "secret_path"],
  // A Terraform state keeps a provider's password in clear text; the
  // backup does not end with `.tfstate`, so it has its own ending.
  ["terraform.tfstate", "secret_path"],
  ["terraform.tfstate.backup", "secret_path"],
  ["infra/prod.TFSTATE", "secret_path"],
  // A folder of secrets refuses everything under it, at any depth.
  [".aws", "secret_path"],
  [".aws/credentials", "secret_path"],
  ["home/.ssh/known_hosts", "secret_path"],
  [".SSH/config", "secret_path"],
  [".gnupg/pubring.kbx", "secret_path"],
  // The folder that each tool writes its credential into today.
  [".docker/config.json", "secret_path"],
  [".DOCKER/config.json", "secret_path"],
  [".kube/config", "secret_path"],
  [".cargo/credentials.toml", "secret_path"],
  [".cargo/config.toml", "secret_path"],
  [".m2/settings.xml", "secret_path"],
  [".gem/credentials", "secret_path"],
  [".gem/specs.yml", "secret_path"],
  [".azure/accessTokens.json", "secret_path"],
  ["tools/.kube/config", "secret_path"],
];

test("every refused form answers its own reason", () => {
  for (const [value, reason] of REFUSED) {
    expect(parseRepositoryPath(value), JSON.stringify(value)).toEqual({
      ok: false,
      reason,
    });
  }
  // Every lexical reason has a case.
  const lexical = new Set(REFUSED.map(([, reason]) => reason));
  const fileSystemReasons = [
    "outside",
    "alias",
    "hard_link",
    "changed",
    "other_device",
    "unsettled",
  ];
  for (const reason of REPOSITORY_PATH_REFUSALS) {
    if (!fileSystemReasons.includes(reason)) {
      expect(lexical.has(reason), reason).toBe(true);
    }
  }
});

test("the lengths are bounds: a path and a segment of exactly the bound pass", () => {
  const segment = "s".repeat(MAX_REPOSITORY_PATH_SEGMENT_LENGTH);
  expect(parseRepositoryPath(segment).ok).toBe(true);
  const segments: string[] = [];
  while (segments.join("/").length < MAX_REPOSITORY_PATH_LENGTH - 100) {
    segments.push("d".repeat(99));
  }
  const exact = segments.join("/");
  const padded = `${exact}/${"f".repeat(MAX_REPOSITORY_PATH_LENGTH - exact.length - 1)}`;
  expect(padded).toHaveLength(MAX_REPOSITORY_PATH_LENGTH);
  expect(parseRepositoryPath(padded).ok).toBe(true);
});

test("segmentRefusal decides the names that a listing shows by the same rules", () => {
  expect(segmentRefusal("index.ts")).toBeNull();
  expect(segmentRefusal(".git")).toBe("git");
  expect(segmentRefusal(".env")).toBe("secret_path");
  expect(segmentRefusal(".envrc")).toBe("secret_path");
  expect(segmentRefusal(".ssh")).toBe("secret_path");
  expect(segmentRefusal(".docker")).toBe("secret_path");
  expect(segmentRefusal("credentials.toml")).toBe("secret_path");
  expect(segmentRefusal("terraform.tfstate")).toBe("secret_path");
  expect(segmentRefusal(".gitignore")).toBeNull();
  expect(segmentRefusal(".env.example")).toBeNull();
  expect(segmentRefusal("envrc")).toBeNull();
  expect(segmentRefusal("nul")).toBe("device_name");
  expect(segmentRefusal("a:b")).toBe("stream");
  expect(segmentRefusal("a\\b")).toBe("backslash");
  expect(segmentRefusal("line\nbreak")).toBe("control");
  expect(segmentRefusal("end.")).toBe("trailing_dot_space");
  expect(segmentRefusal("")).toBe("empty_segment");
});

test("every entry of the secret list refuses its name, at the top level and at depth", () => {
  const { names, extensions, prefixes, stems, environmentFile } =
    SECRET_PATH_RULES;
  const secrets = [
    ...names,
    ...extensions.map((extension) => `secret${extension}`),
    ...prefixes.map((prefix) => `${prefix}`),
    ...stems.map((stem) => `${stem}.json`),
    ...stems.map((stem) => `${stem}.toml`),
    environmentFile.name,
    `${environmentFile.name}.local`,
    `${environmentFile.name}rc`,
  ];
  for (const name of secrets) {
    expect(segmentRefusal(name), name).toBe("secret_path");
    expect(parseRepositoryPath(name), name).toEqual({
      ok: false,
      reason: "secret_path",
    });
    expect(parseRepositoryPath(`a/b/${name}`), name).toEqual({
      ok: false,
      reason: "secret_path",
    });
    expect(parseRepositoryPath(name.toUpperCase()), name).toEqual({
      ok: false,
      reason: "secret_path",
    });
  }
  for (const allowed of environmentFile.allowed) {
    expect(segmentRefusal(allowed), allowed).toBeNull();
  }
});

test("the secret list is frozen in every part", () => {
  expect(Object.isFrozen(SECRET_PATH_RULES)).toBe(true);
  for (const part of [
    SECRET_PATH_RULES.names,
    SECRET_PATH_RULES.extensions,
    SECRET_PATH_RULES.prefixes,
    SECRET_PATH_RULES.stems,
    SECRET_PATH_RULES.environmentFile,
    SECRET_PATH_RULES.environmentFile.allowed,
  ]) {
    expect(Object.isFrozen(part)).toBe(true);
  }
  // Every name is written in lower case, since a segment is compared so.
  for (const name of [
    ...SECRET_PATH_RULES.names,
    ...SECRET_PATH_RULES.extensions,
    ...SECRET_PATH_RULES.prefixes,
    ...SECRET_PATH_RULES.stems,
    SECRET_PATH_RULES.environmentFile.name,
    ...SECRET_PATH_RULES.environmentFile.allowed,
  ]) {
    expect(name, name).toBe(name.toLowerCase());
  }
});

test("a parsed path is frozen", () => {
  const parsed = parseRepositoryPath("src/a.ts");
  expect(Object.isFrozen(parsed)).toBe(true);
  if (parsed.ok) {
    expect(Object.isFrozen(parsed.path)).toBe(true);
    expect(Object.isFrozen(parsed.path.segments)).toBe(true);
  }
});
