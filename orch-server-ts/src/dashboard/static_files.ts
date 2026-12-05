import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import type { FastifyReply, FastifyRequest } from "fastify";
import { ifNoneMatchHit } from "../http/conditional_cache.js";

export async function sendFile(
  reply: FastifyReply,
  filePath: string,
  cacheControl: string | undefined,
): Promise<FastifyReply> {
  const contentType = MIME_TYPES[extname(filePath).toLowerCase()];
  if (contentType !== undefined) reply.type(contentType);
  if (cacheControl !== undefined) reply.header("cache-control", cacheControl);
  return reply.send(createReadStream(filePath));
}

export async function sendRevalidatedFile(
  request: FastifyRequest,
  reply: FastifyReply,
  filePath: string,
): Promise<FastifyReply> {
  const info = await stat(filePath);
  const etag = `"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`;
  const lastModified = info.mtime.toUTCString();
  reply.header("etag", etag).header("last-modified", lastModified);
  const since = request.headers["if-modified-since"];
  const notModified = request.headers["if-none-match"] !== undefined
    ? ifNoneMatchHit(request.headers["if-none-match"], etag)
    : typeof since === "string" && Date.parse(since) >= Math.floor(info.mtimeMs / 1000) * 1000;
  if (notModified) return reply.header("cache-control", "public, no-cache").code(304).send();
  return sendFile(reply, filePath, "public, no-cache");
}

export function safeFilePath(root: string, relativePath: string): string | undefined {
  if (relativePath.includes("\0")) return undefined;
  const candidate = resolve(root, relativePath);
  return candidate === root || candidate.startsWith(`${root}${sep}`)
    ? candidate
    : undefined;
}

export async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

const MIME_TYPES: Readonly<Record<string, string>> = {
  ".css": "text/css; charset=utf-8",
  ".avif": "image/avif",
  ".gif": "image/gif",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".ttf": "font/ttf",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".wasm": "application/wasm",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".xml": "application/xml; charset=utf-8",
};
