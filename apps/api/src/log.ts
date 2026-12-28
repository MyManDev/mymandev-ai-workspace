import type { FastifyRequest } from "fastify";

/** Logs the path without the query string, so a token in a URL never reaches the logs. */
export function serializeRequest(request: FastifyRequest) {
  return {
    method: request.method,
    url: request.url.split("?", 1)[0],
    remoteAddress: request.ip,
  };
}

/** Own keys of driver and ORM errors that carry SQL, query parameters or row details. */
const QUERY_DATA_KEYS = ["query", "params", "detail"];

function carriesQueryData(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    QUERY_DATA_KEYS.some((key) => key in value)
  );
}

/**
 * Whether an error of Node.js names the other side of a connection: a failed
 * connect, a name that did not resolve, or a certificate of another host.
 */
function namesServer(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    ("hostname" in value ||
      "host" in value ||
      ("syscall" in value && value.syscall === "connect"))
  );
}

/**
 * Allowlist error serializer. An error that may carry SQL, query parameters or
 * row details (Drizzle and driver errors) is logged without message and stack,
 * because their message itself contains the parameter values. So is an error
 * that names the server of a connection, such as the database's host; its code
 * tells what failed.
 */
export function serializeError(
  error: unknown,
  depth = 0,
): {
  type: string;
  message: string;
  stack: string;
  [key: string]: unknown;
} {
  if (!(error instanceof Error)) {
    return { type: typeof error, message: "", stack: "" };
  }
  const fields = error as Error & { code?: unknown; statusCode?: unknown };
  const redacted =
    carriesQueryData(error) || carriesQueryData(error.cause)
      ? "[redacted: may contain query data]"
      : namesServer(error) || namesServer(error.cause)
        ? "[redacted: may name a server]"
        : undefined;
  return {
    type: error.name,
    code: typeof fields.code === "string" ? fields.code : undefined,
    statusCode:
      typeof fields.statusCode === "number" ? fields.statusCode : undefined,
    message: redacted ?? error.message,
    stack: redacted === undefined ? (error.stack ?? "") : "",
    cause:
      error.cause === undefined || depth >= 2
        ? undefined
        : serializeError(error.cause, depth + 1),
  };
}
