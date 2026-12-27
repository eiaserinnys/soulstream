import { readFileSync, statSync } from "node:fs";

import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";

import { formatAttachmentPathNote } from "@soulstream/wire-schema/attachment-path-notes";
import type { Logger } from "pino";

import { getImageAttachmentMediaType } from "../attachments/image_media.js";

export interface ClaudeUserMessageIdentity {
  uuid: string;
  priority?: SDKUserMessage["priority"];
  origin?: SDKUserMessage["origin"];
}

export const DEFAULT_MAX_INLINE_IMAGE_COUNT = 20;
export const DEFAULT_MAX_INLINE_IMAGE_BASE64_BYTES = 20 * 1024 * 1024;
export const DEFAULT_MAX_INLINE_IMAGE_TOTAL_BASE64_BYTES = 64 * 1024 * 1024;

export interface ClaudeUserMessageImageSummary {
  totalImages: number;
  inlinedImages: number;
  omittedImages: number;
  inlinedBase64Bytes: number;
  omittedPaths: string[];
}

export interface ClaudeUserMessageImageOptions {
  maxInlineImages?: number;
  maxSingleImageBase64Bytes?: number;
  maxTotalImageBase64Bytes?: number;
  onImagesOmitted?: (summary: ClaudeUserMessageImageSummary) => void;
}

export function imageOmissionLogger(logger: Logger, path: "foreground" | "tool_boundary") {
  return ({ totalImages, inlinedImages, omittedImages, inlinedBase64Bytes }: ClaudeUserMessageImageSummary) =>
    logger.info(
      { path, totalImages, inlinedImages, omittedImages, inlinedBase64Bytes },
      "Claude image attachments omitted from inline content",
    );
}

export function makeUserMessage(
  content: string,
  imageAttachmentPaths?: string[],
  identity?: ClaudeUserMessageIdentity,
  imageOptions?: ClaudeUserMessageImageOptions,
): SDKUserMessage {
  return {
    type: "user",
    message: {
      role: "user",
      content: buildUserMessageContent(content, imageAttachmentPaths, imageOptions),
    },
    parent_tool_use_id: null,
    priority: identity?.priority ?? "now",
    ...(identity
      ? {
          uuid: identity.uuid as NonNullable<SDKUserMessage["uuid"]>,
          origin: identity.origin ?? { kind: "human" as const },
        }
      : {}),
  };
}

type ClaudeUserContentBlock = Exclude<SDKUserMessage["message"]["content"], string>[number];

function buildUserMessageContent(
  prompt: string,
  imageAttachmentPaths?: string[],
  {
    maxInlineImages = DEFAULT_MAX_INLINE_IMAGE_COUNT,
    maxSingleImageBase64Bytes = DEFAULT_MAX_INLINE_IMAGE_BASE64_BYTES,
    maxTotalImageBase64Bytes = DEFAULT_MAX_INLINE_IMAGE_TOTAL_BASE64_BYTES,
    onImagesOmitted,
  }: ClaudeUserMessageImageOptions = {},
): SDKUserMessage["message"]["content"] {
  if (!imageAttachmentPaths?.length) return prompt;

  const images = imageAttachmentPaths.map((path) => {
    const mediaType = getImageAttachmentMediaType(path);
    if (!mediaType) throw new Error(`Unsupported image attachment type: ${path}`);
    const size = readAttachment(path, () => statSync(path).size);
    return { path, mediaType, bytes: Math.ceil(size / 3) * 4, selected: false };
  });

  let remaining = maxTotalImageBase64Bytes;
  let slots = maxInlineImages;
  for (let i = images.length - 1; i >= 0 && slots > 0; i--) {
    const image = images[i]!;
    if (image.bytes > maxSingleImageBase64Bytes || image.bytes > maxTotalImageBase64Bytes) continue;
    if (image.bytes > remaining) break;
    image.selected = true;
    remaining -= image.bytes;
    slots--;
  }

  const content: ClaudeUserContentBlock[] = [{ type: "text", text: prompt }];
  const omittedPaths: string[] = [];
  let inlinedBase64Bytes = 0;
  for (const { path, mediaType, selected } of images) {
    if (selected) {
      const data = readAttachment(path, () => readFileSync(path).toString("base64"));
      if (data.length <= maxSingleImageBase64Bytes && inlinedBase64Bytes + data.length <= maxTotalImageBase64Bytes) {
        content.push({ type: "image", source: { type: "base64", media_type: mediaType, data } });
        inlinedBase64Bytes += data.length;
        continue;
      }
    }
    omittedPaths.push(path);
  }

  if (omittedPaths.length) {
    const totalImages = images.length;
    const omittedImages = omittedPaths.length;
    content.push({
      type: "text",
      text: [
        `이미지 ${totalImages}개 중 ${omittedImages}개는 인라인 상한을 넘어 제외했습니다. 필요하면 Read 도구로 확인하세요.`,
        ...omittedPaths.map(formatAttachmentPathNote),
      ].join("\n"),
    });
    onImagesOmitted?.({
      totalImages, inlinedImages: totalImages - omittedImages, omittedImages, inlinedBase64Bytes, omittedPaths,
    });
  }
  return content;
}

function readAttachment<T>(path: string, read: () => T): T {
  try {
    return read();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to read image attachment ${path}: ${message}`);
  }
}
