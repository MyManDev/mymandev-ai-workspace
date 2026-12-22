// The last key check of each provider connection of this device (#32, the
// Project Manager's decision of 2026-12-22), so that the Account screen
// still says what the provider answered after a restart, instead of
// forgetting it and asking the person to check again.
//
// One small versioned JSON file in the application's data folder (Electron's
// `userData` path, `appData` and `DATA_FOLDER_NAME`), written atomically
// like the device files, exactly as the seen claims are kept
// (claims/seen-store.ts). No new storage mechanism, and nothing here
// encrypts: a verdict is not secret.
//
// Each entry names the connection, the model that was checked, the verdict,
// and when the check answered. It holds no device ID, no account, no label,
// and no key: a connection belongs to one device, so a verdict is reachable
// only while that device's list holds the connection, and the service drops
// the entries of connections that the list no longer holds. The model is
// part of the entry because the verdict was the provider's answer for that
// model: once the person chooses another one, the entry no longer applies
// and the connection is unchecked again.
import path from "node:path";
import {
  ProviderConnectionIdSchema,
  UtcTimestampSchema,
} from "@mymandev/protocol";
import * as z from "zod";
import {
  isTemporaryFileOf,
  KEY_FOLDER_MODE,
  type KeyFileSystem,
  nodeKeyFileSystem,
  readFileIfPresent,
  removeFile,
  writeFileAtomic,
} from "../device-key/atomic-file.ts";
import { ProviderModelIdSchema } from "../provider-keys/key-file.ts";
import {
  PROVIDER_CHECK_VERDICTS,
  type ProviderCheckVerdict,
} from "./key-check.ts";

/** The file of the last provider key checks, in the data folder. */
export const PROVIDER_CHECK_FILE = "provider-checks.json";

/** The format version that this build writes and reads. */
export const PROVIDER_CHECK_VERSION = 1;

/**
 * At most this many entries are kept, one for each connection. A device
 * holds at most 10 connections (the protocol's
 * `PROVIDER_CONNECTION_COUNT_LIMITS`), and the service writes only entries
 * of the connections that its list holds, so the limit is far above what a
 * correct file holds and only bounds a file that something else wrote.
 */
export const MAX_PROVIDER_CHECK_ENTRIES = 100;

/** A full file is about 20 KB; a larger one is not a file of this format. */
const MAX_PROVIDER_CHECK_BYTES = 64 * 1024;

const ProviderCheckFileSchema = z.strictObject({
  version: z.literal(PROVIDER_CHECK_VERSION),
  entries: z
    .array(
      z.strictObject({
        providerConnectionId: ProviderConnectionIdSchema,
        /**
         * The model that was checked, or null for a connection of a kind
         * with no model to choose. Only its shape is checked, as the key
         * file checks a stored model: a model that this version no longer
         * offers keeps the entry readable, and the service compares it with
         * the model stored now.
         */
        model: ProviderModelIdSchema.nullable(),
        verdict: z.enum(PROVIDER_CHECK_VERDICTS),
        at: UtcTimestampSchema,
      }),
    )
    .max(MAX_PROVIDER_CHECK_ENTRIES),
});

/** What the last check of one connection found. */
export interface ProviderCheckEntry {
  readonly providerConnectionId: string;
  /** The model that was checked, as text; null for a kind with none. */
  readonly model: string | null;
  readonly verdict: ProviderCheckVerdict;
  /** When the check answered, ISO 8601 in UTC. */
  readonly at: string;
}

/**
 * What the data folder holds: no file, the entries, or a file that is not
 * one of this format.
 */
export type ProviderCheckRead =
  | { readonly kind: "none" }
  | {
      readonly kind: "entries";
      readonly entries: readonly ProviderCheckEntry[];
    }
  | { readonly kind: "corrupt" };

export interface ProviderCheckStore {
  /**
   * Deletes the temporary files that a stopped write left, best effort, and
   * reads the entries strictly. Rejects only when the file cannot be read.
   */
  readonly read: () => Promise<ProviderCheckRead>;
  /**
   * Writes the entries atomically, in their order. Throws a `TypeError`
   * that names no value for entries outside the format.
   */
  readonly write: (entries: readonly ProviderCheckEntry[]) => Promise<void>;
}

export interface ProviderCheckStoreOptions {
  /** The data folder: Electron's `userData` path. */
  readonly folder: string;
  /** `process.platform`. */
  readonly platform: NodeJS.Platform;
  /** Defaults to `node:fs/promises`. */
  readonly fileSystem?: KeyFileSystem;
}

function frozenEntries(
  entries: readonly ProviderCheckEntry[],
): readonly ProviderCheckEntry[] {
  return Object.freeze(
    entries.map((entry) =>
      Object.freeze({
        providerConnectionId: entry.providerConnectionId,
        model: entry.model,
        verdict: entry.verdict,
        at: entry.at,
      }),
    ),
  );
}

/**
 * Decodes the bytes of a provider check file, or returns null when they are
 * not one. A connection named twice keeps the later entry, in its place.
 */
export function decodeProviderChecks(
  bytes: Uint8Array,
): readonly ProviderCheckEntry[] | null {
  if (bytes.length > MAX_PROVIDER_CHECK_BYTES) {
    return null;
  }
  let value: unknown;
  try {
    value = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    ) as unknown;
  } catch {
    return null;
  }
  const parsed = ProviderCheckFileSchema.safeParse(value);
  if (!parsed.success) {
    return null;
  }
  const unique = new Map<string, (typeof parsed.data.entries)[number]>();
  for (const entry of parsed.data.entries) {
    unique.delete(entry.providerConnectionId);
    unique.set(entry.providerConnectionId, entry);
  }
  return frozenEntries([...unique.values()]);
}

/** Encodes the entries as the bytes of a provider check file. */
export function encodeProviderChecks(
  entries: readonly ProviderCheckEntry[],
): Uint8Array {
  const parsed = ProviderCheckFileSchema.safeParse({
    version: PROVIDER_CHECK_VERSION,
    entries: frozenEntries(entries),
  });
  if (!parsed.success) {
    const field =
      parsed.error.issues[0]?.path.map(String).join(".") || "entries";
    throw new TypeError(`Invalid provider check field ${field}`);
  }
  return Buffer.from(`${JSON.stringify(parsed.data)}\n`, "utf8");
}

export function createProviderCheckStore(
  options: ProviderCheckStoreOptions,
): ProviderCheckStore {
  const { folder, platform } = options;
  const fileSystem = options.fileSystem ?? nodeKeyFileSystem;
  const file = path.join(folder, PROVIDER_CHECK_FILE);

  /**
   * Deletes the temporary files that a write left when the process stopped,
   * as the seen claims store does. Best effort: a failure changes nothing,
   * and the read goes on.
   */
  async function removeTemporaryFiles(): Promise<void> {
    try {
      for (const name of await fileSystem.readdir(folder)) {
        if (isTemporaryFileOf(name, PROVIDER_CHECK_FILE)) {
          await removeFile(fileSystem, path.join(folder, name)).catch(
            () => undefined,
          );
        }
      }
    } catch {
      // A missing or unreadable folder leaves nothing to delete.
    }
  }

  return Object.freeze({
    read: async (): Promise<ProviderCheckRead> => {
      await removeTemporaryFiles();
      const bytes = await readFileIfPresent(fileSystem, file);
      if (bytes === null) {
        return Object.freeze({ kind: "none" });
      }
      const entries = decodeProviderChecks(bytes);
      return entries === null
        ? Object.freeze({ kind: "corrupt" })
        : Object.freeze({ kind: "entries", entries });
    },
    write: async (entries: readonly ProviderCheckEntry[]): Promise<void> => {
      const bytes = encodeProviderChecks(entries);
      await fileSystem.mkdir(folder, {
        recursive: true,
        mode: KEY_FOLDER_MODE,
      });
      await writeFileAtomic(fileSystem, file, bytes, platform);
    },
  });
}
