import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import ipaddr from "ipaddr.js";
import { objectUrl, signedFetch, type R2BoardAssetStorageConfig, type SignInput } from "../runtime/live_board_asset_storage.js";
import { ArchiveStorageError, type ArchiveObjectStore, validateBody, validateKey } from "./object_store.js";

export type S3ArchiveConfig = R2BoardAssetStorageConfig & { region: string; forcePathStyle: boolean };
type Lookup = (hostname: string) => Promise<{ address: string; family: number }[]>;
const resolve: Lookup = hostname => lookup(hostname, { all: true });
function endpointUrl(endpoint: string): URL {
  let url: URL;
  try { url = new URL(endpoint); } catch { throw new ArchiveStorageError("invalid_endpoint", "Invalid S3 endpoint"); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new ArchiveStorageError("invalid_endpoint", "S3 endpoint must be an HTTP or HTTPS origin");
  }
  return url;
}
export async function validateS3Endpoint(endpoint: string, resolveHost: Lookup = resolve): Promise<void> {
  await validateS3Address(endpointUrl(endpoint), resolveHost);
}
async function validateS3Address(url: URL, resolveHost: Lookup = resolve): Promise<void> {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  let addresses: { address: string; family: number }[];
  try { addresses = isIP(host) ? [{ address: host, family: isIP(host) }] : await resolveHost(host); }
  catch { throw new ArchiveStorageError("network", "S3 endpoint lookup failed"); }
  if (!addresses.length) throw new ArchiveStorageError("network", "S3 endpoint lookup returned no addresses");
  const ranges = addresses.map(({ address }) => {
    const ip = ipaddr.process(address); const range = ip.range();
    if (["linkLocal", "unspecified", "multicast", "broadcast", "reserved"].includes(range)
      || ip.toString() === "100.100.100.200" || ip.toString() === "fd00:ec2::254") {
      throw new ArchiveStorageError("ssrf_blocked", "S3 endpoint address is blocked");
    }
    return range;
  });
  if (url.protocol === "http:" && ranges.some(range => !["loopback", "private", "uniqueLocal", "carrierGradeNat"].includes(range))) {
    throw new ArchiveStorageError("http_not_allowed", "HTTP is allowed only for private S3 endpoints");
  }
}
export function createS3ArchiveStore(config: S3ArchiveConfig): ArchiveObjectStore {
  async function request(input: SignInput): Promise<Response> {
    endpointUrl(config.endpoint);
    await validateS3Address(objectUrl(config, input.storageKey));
    let response: Response;
    try { response = await signedFetch(config, input); }
    catch (error) { throw new ArchiveStorageError((error as Error).name === "TimeoutError" ? "timeout" : "network", "S3 request failed"); }
    if (response.status === 401 || response.status === 403) throw new ArchiveStorageError("auth_failed", "S3 authorization failed");
    if (!response.ok && response.status !== 404) throw new ArchiveStorageError("network", `S3 request failed (${response.status})`);
    return response;
  }
  return {
    async put(key, body, options) {
      validateKey(key); validateBody(body, options);
      const response = await request({ method: "PUT", storageKey: key, body,
        headers: { "content-type": "application/octet-stream", "content-length": String(body.byteLength) }, payloadSha256: options.sha256 });
      if (response.status === 404) throw new ArchiveStorageError("not_found", "S3 bucket not found");
    },
    async head(key) { validateKey(key); const response = await request({ method: "HEAD", storageKey: key });
      return response.status === 404 ? null : { byteSize: Number(response.headers.get("content-length")) }; },
    async get(key) { validateKey(key); const response = await request({ method: "GET", storageKey: key });
      return response.status === 404 ? null : Buffer.from(await response.arrayBuffer()); },
    async delete(key) { validateKey(key); await request({ method: "DELETE", storageKey: key }); },
  };
}
