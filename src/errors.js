/**
 * Driver errors. Writes and bad statements fail LOUD (throw), never a falsy
 * return — the framework's graph layer relies on this.
 */

export class UltipaError extends Error {
  /** A gqldb server or protocol error. `code` is the gRPC status name when known. */
  constructor(message, { code = null, cause = null } = {}) {
    super(message);
    this.name = 'UltipaError';
    this.message = message;
    this.code = code;
    if (cause) this.cause = cause;
  }
}

export class UltipaConnectError extends UltipaError {
  /** Could not connect within the timeout. Names host, port and elapsed seconds. */
  constructor(host, port, elapsed, cause = null) {
    super(
      `could not connect to ultipa at ${host}:${port} within ${elapsed.toFixed(2)}s`,
      { code: 'UNAVAILABLE', cause }
    );
    this.name = 'UltipaConnectError';
    this.host = host;
    this.port = port;
    this.elapsed = elapsed;
  }
}
