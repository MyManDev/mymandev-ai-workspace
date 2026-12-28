import { ORIGIN } from "@mymandev/api/src/auth/device-test-support.ts";
import type {
  ConnectionSocket,
  OpenSocket,
  SocketEvents,
} from "@mymandev/desktop/src/main/connection/client.ts";
import type { ApiFetch } from "@mymandev/desktop/src/main/session/api-call.ts";
import assert from "node:assert/strict";

/** WebSocket close code of a connection that ended without a close frame. */
const CONNECTION_LOST = 1006;

export interface Network {
  /** What Electron's `net.fetch` is in production. */
  readonly fetch: ApiFetch;
  /** What Electron's `net.WebSocket` is in production. */
  readonly openSocket: OpenSocket;
  /** Every request that the server answered, as `POST /path 200`. */
  readonly answered: () => readonly string[];
  /** Whether no request is on its way. */
  readonly idle: () => boolean;
  /** The computer loses its network at once. */
  readonly cut: () => void;
  readonly restore: () => void;
  /**
   * Loses the answer of the next request that `matches`, given as
   * `POST /path`. The server has handled the request by then.
   */
  readonly loseNextAnswer: (matches: RegExp) => void;
  /**
   * From now until the next `cut`, no frame of the server arrives, although
   * the connection looks open and the computer's own frames go out.
   */
  readonly loseIncomingFrames: () => void;
}

/**
 * The network between one computer and the server at `base`: real requests
 * and a real WebSocket over loopback, which a test can cut. The desktop
 * believes that it talks to `ORIGIN`, because its signatures name that
 * origin as their audience.
 */
export function createNetwork(base: string): Network {
  let online = true;
  let deaf = false;
  let lost: RegExp | null = null;
  const answered: string[] = [];
  let onTheWay = 0;
  /** Ends each open connection, as the desktop sees it. */
  const open = new Set<() => void>();

  const send: ApiFetch = async (url, init) => {
    assert.ok(url.startsWith(`${ORIGIN}/`), "a request leaves the API origin");
    const path = url.slice(ORIGIN.length);
    if (!online) {
      throw new TypeError("fetch failed");
    }
    const response = await fetch(`${base}${path}`, init);
    // The whole answer arrives before the test's faults apply to it.
    const body = await response.arrayBuffer();
    const request = `${init.method ?? "GET"} ${path}`;
    answered.push(`${request} ${response.status}`);
    if (!online) {
      throw new TypeError("fetch failed");
    }
    if (lost?.test(request) === true) {
      lost = null;
      throw new TypeError("terminated");
    }
    return new Response(body.byteLength === 0 ? null : body, response);
  };

  const fetchOverLoopback: ApiFetch = async (url, init) => {
    onTheWay += 1;
    try {
      return await send(url, init);
    } finally {
      onTheWay -= 1;
    }
  };

  function openSocket(url: string, events: SocketEvents): ConnectionSocket {
    if (!online) {
      setImmediate(() => events.close(CONNECTION_LOST, ""));
      return { bufferedAmount: () => 0, send: () => {}, close: () => {} };
    }
    const socket = new WebSocket(
      url.replace(ORIGIN.replace(/^http/, "ws"), base.replace(/^http/, "ws")),
    );
    let ended = false;
    const end = (code: number, reason: string) => {
      if (!ended) {
        ended = true;
        open.delete(drop);
        events.close(code, reason);
      }
    };
    const drop = () => {
      end(CONNECTION_LOST, "");
      socket.close();
    };
    open.add(drop);
    socket.addEventListener("open", () => {
      if (!ended) {
        events.open();
      }
    });
    socket.addEventListener("message", (event) => {
      if (!ended && !deaf) {
        events.message(event.data);
      }
    });
    socket.addEventListener("close", (event) => end(event.code, event.reason));
    return {
      bufferedAmount: () => socket.bufferedAmount,
      send: (data) => {
        if (!ended) {
          socket.send(data);
        }
      },
      close: (code) => socket.close(code),
    };
  }

  return {
    fetch: fetchOverLoopback,
    openSocket,
    answered: () => [...answered],
    idle: () => onTheWay === 0,
    cut: () => {
      online = false;
      deaf = false;
      for (const drop of [...open]) {
        drop();
      }
    },
    restore: () => {
      online = true;
    },
    loseNextAnswer: (matches) => {
      lost = matches;
    },
    loseIncomingFrames: () => {
      deaf = true;
    },
  };
}
