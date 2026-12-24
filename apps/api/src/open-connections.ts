// The HTTP connections of the server, for its shutdown, and for a handshake
// that comes while a request still runs. `server.close()` waits for every open
// connection. Node.js closes the ones that wait for a next request, but not
// one that has sent nothing yet, and it stops the check of the request
// timeout, so such a connection would hold the shutdown until the process is
// ended by force.
import type { Server } from "node:http";
import type { Socket } from "node:net";

export interface OpenConnections {
  /**
   * Destroys every connection on which no request is running. A WebSocket
   * counts as one, because Node.js reports its handshake as an upgrade and
   * not as a request.
   */
  readonly destroyUnused: () => void;
  /** Whether a request of this connection still waits for its answer. */
  readonly isRunning: (socket: Socket) => boolean;
}

/** Follows the connections of `server` from now on. */
export function trackConnections(server: Server): OpenConnections {
  /** The open connections, each with the number of its running requests. */
  const running = new Map<Socket, number>();
  const change = (socket: Socket, by: number) => {
    const count = running.get(socket);
    if (count !== undefined) {
      running.set(socket, count + by);
    }
  };
  server.on("connection", (socket: Socket) => {
    running.set(socket, 0);
    socket.once("close", () => {
      running.delete(socket);
    });
  });
  server.on("request", ({ socket }, response) => {
    change(socket, 1);
    // Also when the connection ends before the answer is complete.
    response.once("close", () => {
      change(socket, -1);
    });
  });
  return {
    destroyUnused: () => {
      for (const [socket, count] of running) {
        if (count === 0) {
          socket.destroy();
        }
      }
    },
    isRunning: (socket) => (running.get(socket) ?? 0) > 0,
  };
}
