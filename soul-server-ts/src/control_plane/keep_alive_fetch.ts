import { Agent as HttpAgent, request as httpRequest, type IncomingMessage } from "node:http";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import { promisify } from "node:util";
import { brotliDecompress, gunzip } from "node:zlib";

const AGENT_OPTIONS = {
  keepAlive: true,
  keepAliveMsecs: 60_000,
  maxSockets: 32,
  maxFreeSockets: 16,
};

const DECODERS = new Map<string, (body: Buffer) => Promise<Buffer>>([
  ["gzip", promisify(gunzip)],
  ["br", promisify(brotliDecompress)],
]);

const DEFAULT_REQUEST_HEADERS = {
  accept: "*/*",
  "accept-encoding": [...DECODERS.keys()].join(", "),
  "user-agent": "node",
};

const BODYLESS_STATUSES: ReadonlySet<number> = new Set([204, 205, 304]);

interface Exchange {
  message: IncomingMessage;
  body: Buffer;
}

/**
 * `fetch` over persistent node:http(s) agents. The whole body is read before the
 * Response resolves so an unread body never pins a pooled socket. Redirects are
 * returned to the caller instead of followed.
 */
export function createKeepAliveFetch(): typeof fetch {
  const httpAgent = new HttpAgent(AGENT_OPTIONS);
  const httpsAgent = new HttpsAgent(AGENT_OPTIONS);

  return async (input, init) => {
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    const request = new Request(input, { ...init, signal: null });
    const url = new URL(request.url);
    const secure = url.protocol === "https:";
    const { message, body } = await exchange(
      secure ? httpsRequest : httpRequest,
      url,
      {
        method: request.method,
        headers: { ...DEFAULT_REQUEST_HEADERS, ...Object.fromEntries(request.headers) },
        agent: secure ? httpsAgent : httpAgent,
      },
      request.body === null ? undefined : Buffer.from(await request.arrayBuffer()),
      signal,
    );
    return await toResponse(message, body);
  };
}

function exchange(
  send: typeof httpRequest,
  url: URL,
  options: Parameters<typeof httpRequest>[1],
  body: Buffer | undefined,
  signal: AbortSignal | undefined,
): Promise<Exchange> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const outgoing = send(url, options);
    const abort = (): void => {
      reject(signal?.reason);
      outgoing.destroy();
    };
    const settle = (): void => signal?.removeEventListener("abort", abort);
    const fail = (cause: Error): void => {
      settle();
      reject(new TypeError("fetch failed", { cause }));
    };
    signal?.addEventListener("abort", abort, { once: true });
    outgoing.on("error", fail);
    outgoing.on("response", (message) => {
      const chunks: Buffer[] = [];
      message.on("data", (chunk: Buffer) => chunks.push(chunk));
      message.on("error", fail);
      message.on("end", () => {
        settle();
        resolve({ message, body: Buffer.concat(chunks) });
      });
    });
    outgoing.end(body);
  });
}

async function toResponse(message: IncomingMessage, body: Buffer): Promise<Response> {
  const headers = new Headers();
  for (let index = 0; index < message.rawHeaders.length; index += 2) {
    headers.append(message.rawHeaders[index]!, message.rawHeaders[index + 1]!);
  }
  const status = message.statusCode!;
  const decode = DECODERS.get(message.headers["content-encoding"] ?? "");
  let payload = body;
  if (decode && body.length > 0) {
    payload = await decode(body);
    headers.delete("content-encoding");
    headers.delete("content-length");
  }
  return new Response(BODYLESS_STATUSES.has(status) ? null : new Uint8Array(payload), {
    status,
    statusText: message.statusMessage,
    headers,
  });
}

const nativeFetch = globalThis.fetch;
const sharedTransport = createKeepAliveFetch();

/** Default control-plane transport. A replaced global `fetch` keeps owning these requests. */
export const keepAliveFetch: typeof fetch = (input, init) =>
  globalThis.fetch === nativeFetch
    ? sharedTransport(input, init)
    : globalThis.fetch(input, init);
