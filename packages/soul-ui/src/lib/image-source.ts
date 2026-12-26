import { useCallback, useEffect, useRef, useState } from "react";
import { mimeTypeForUrl } from "@soulstream/wire-schema/attachments";

const HEIC_MIME_TYPES = new Set(["image/heic", "image/heif"]);

function normalizedMimeType(mimeType: string | null | undefined): string {
  return mimeType?.trim().toLowerCase().split(";", 1)[0] ?? "";
}

/** True when the source is an SVG, the one image kind that must stay <img>-only. */
export function isSvgImageSource(
  mimeType: string | null | undefined,
  src?: string | null,
): boolean {
  if (normalizedMimeType(mimeType) === "image/svg+xml") return true;
  if (src) return mimeTypeForUrl(src) === "image/svg+xml";
  return false;
}

/** HEIC/HEIF by MIME type or by the file extension exposed in the address. */
export function isHeicImageSource(
  mimeType: string | null | undefined,
  src?: string | null,
): boolean {
  if (HEIC_MIME_TYPES.has(normalizedMimeType(mimeType))) return true;
  const inferred = mimeTypeForUrl(src);
  return inferred !== null && HEIC_MIME_TYPES.has(inferred);
}

export const HEIC_OBJECT_URL_CACHE_MAX_ENTRIES = 8;

const decodedObjectUrls = new Map<string, string>();
const pendingDecodes = new Map<string, Promise<string>>();

export function clearHeicObjectUrlCache(): void {
  for (const url of decodedObjectUrls.values()) URL.revokeObjectURL(url);
  decodedObjectUrls.clear();
  pendingDecodes.clear();
}

function cacheHeicObjectUrl(src: string, url: string): void {
  decodedObjectUrls.delete(src);
  decodedObjectUrls.set(src, url);
  while (decodedObjectUrls.size > HEIC_OBJECT_URL_CACHE_MAX_ENTRIES) {
    const oldestKey = decodedObjectUrls.keys().next().value;
    if (oldestKey === undefined) break;
    const oldestUrl = decodedObjectUrls.get(oldestKey);
    decodedObjectUrls.delete(oldestKey);
    if (oldestUrl !== undefined && oldestUrl !== url) URL.revokeObjectURL(oldestUrl);
  }
}

/**
 * Fetches the original bytes and decodes them with heic2any. The decoder is
 * loaded with a dynamic import so it stays out of the main bundle; only
 * browsers that cannot paint HEIC (everything but Safari) ever reach it.
 */
export async function decodeHeicToObjectUrl(src: string): Promise<string> {
  const cached = decodedObjectUrls.get(src);
  if (cached !== undefined) {
    decodedObjectUrls.delete(src);
    decodedObjectUrls.set(src, cached);
    return cached;
  }
  const pending = pendingDecodes.get(src);
  if (pending !== undefined) return pending;
  const decoding = (async () => {
    const response = await fetch(src, { credentials: "same-origin" });
    if (!response.ok) throw new Error(`HEIC source request failed: ${response.status}`);
    const blob = await response.blob();
    const { default: heic2any } = await import("heic2any");
    const converted = await heic2any({ blob, toType: "image/jpeg", quality: 0.92 });
    const convertedBlob = Array.isArray(converted) ? converted[0] : converted;
    if (!(convertedBlob instanceof Blob)) throw new Error("HEIC decoder returned no image");
    const url = URL.createObjectURL(convertedBlob);
    cacheHeicObjectUrl(src, url);
    return url;
  })();
  pendingDecodes.set(src, decoding);
  try {
    return await decoding;
  } finally {
    if (pendingDecodes.get(src) === decoding) pendingDecodes.delete(src);
  }
}

export interface HeicImageSource {
  /** The URL to paint. Becomes the decoded blob URL when the browser could not paint HEIC. */
  displaySrc: string | undefined;
  /** A decode attempt is running for the current source. */
  decoding: boolean;
  /** The decoder could not convert the current source. */
  decodeFailed: boolean;
  /**
   * Call from the image's error event. Returns true when the error is being
   * handled (decode started or already attempted) and must not be reported;
   * false when the source is not HEIC and the caller should report the error.
   */
  tryDecode(): boolean;
}

/** Shared HEIC fallback for <img> renderers that do not know whether the browser paints HEIC. */
export function useHeicImageSource(
  src: string | undefined,
  mimeType?: string | null,
): HeicImageSource {
  const [decoded, setDecoded] = useState<{ src: string; url: string } | null>(null);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const [decodingSrc, setDecodingSrc] = useState<string | null>(null);
  const attempted = useRef(new Set<string>());

  useEffect(() => {
    setDecoded(null);
    setFailedSrc(null);
    setDecodingSrc(null);
    attempted.current.clear();
    const cached = src === undefined ? undefined : decodedObjectUrls.get(src);
    if (src !== undefined && cached !== undefined) cacheHeicObjectUrl(src, cached);
  }, [src]);

  const cachedUrl = src === undefined ? undefined : decodedObjectUrls.get(src);

  const tryDecode = useCallback((): boolean => {
    if (!src || !isHeicImageSource(mimeType, src)) return false;
    if (decoded?.src === src || failedSrc === src) return false;
    if (decodedObjectUrls.has(src)) return false;
    if (attempted.current.has(src)) return true;
    if (typeof window === "undefined") return false;
    attempted.current.add(src);
    setDecodingSrc(src);
    void decodeHeicToObjectUrl(src).then(url => {
      setDecoded({ src, url });
      setDecodingSrc(null);
    }).catch(() => {
      setDecodingSrc(null);
      setFailedSrc(src);
    });
    return true;
  }, [src, mimeType, decoded, failedSrc]);

  const displaySrc = decoded && decoded.src === src ? decoded.url : cachedUrl ?? src;

  return {
    displaySrc,
    decoding: decodingSrc === src,
    decodeFailed: failedSrc === src,
    tryDecode,
  };
}
