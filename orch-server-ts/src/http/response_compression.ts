import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";
import type { FastifyInstance, FastifyReply } from "fastify";

const MIN_COMPRESSIBLE_BYTES = 1024;
const DYNAMIC_BROTLI_QUALITY = 4;
const UNCOMPRESSIBLE_STATUS_CODES = new Set([204, 206, 304]);
const COMPRESSIBLE_APPLICATION_TYPES = new Set(["application/json", "application/javascript", "image/svg+xml"]);

const brotliAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);
const compressors = {
  br: (body: Buffer) => brotliAsync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: DYNAMIC_BROTLI_QUALITY } }),
  gzip: (body: Buffer) => gzipAsync(body),
};
type ContentCoding = keyof typeof compressors;
const PREFERRED_CODINGS: readonly ContentCoding[] = ["br", "gzip"];

export function registerResponseCompression(app: FastifyInstance): void {
  app.addHook("onSend", async (request, reply, payload) => {
    if (request.method === "HEAD" || UNCOMPRESSIBLE_STATUS_CODES.has(reply.statusCode)) return payload;
    if (typeof payload !== "string" && !Buffer.isBuffer(payload)) return payload;
    if (reply.hasHeader("content-encoding") || !isCompressibleType(reply.getHeader("content-type"))) return payload;
    if (Buffer.byteLength(payload) < MIN_COMPRESSIBLE_BYTES) return payload;
    const coding = preferredCoding(request.headers["accept-encoding"]);
    if (coding === undefined) return payload;

    const compressed = await compressors[coding](Buffer.from(payload));
    reply.header("content-encoding", coding).header("content-length", compressed.length);
    varyOnAcceptEncoding(reply);
    weakenEtag(reply);
    return compressed;
  });
}

function isCompressibleType(contentType: number | string | string[] | undefined): boolean {
  const mediaType = String(contentType ?? "").split(";", 1)[0]!.trim().toLowerCase();
  if (mediaType === "text/event-stream") return false;
  return mediaType.startsWith("text/") || COMPRESSIBLE_APPLICATION_TYPES.has(mediaType);
}

function preferredCoding(acceptEncoding: string | string[] | undefined): ContentCoding | undefined {
  const accepted = new Set(String(acceptEncoding ?? "").split(",").flatMap((entry) => {
    const [coding, ...parameters] = entry.split(";").map((part) => part.trim().toLowerCase());
    const refused = parameters.some((parameter) => parameter.startsWith("q=") && Number(parameter.slice(2)) === 0);
    return refused ? [] : [coding];
  }));
  return PREFERRED_CODINGS.find((coding) => accepted.has(coding));
}

function varyOnAcceptEncoding(reply: FastifyReply): void {
  const vary = reply.getHeader("vary");
  reply.header("vary", vary === undefined ? "Accept-Encoding" : `${String(vary)}, Accept-Encoding`);
}

function weakenEtag(reply: FastifyReply): void {
  const etag = reply.getHeader("etag");
  if (typeof etag === "string" && !etag.startsWith("W/")) reply.header("etag", `W/${etag}`);
}
