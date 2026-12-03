import { describe, expect, it, vi } from "vitest";

import {
  createAttachmentReadService,
  type AttachmentAssetRow,
  type AttachmentReadObjectStorage,
  type AttachmentReadRepository,
} from "../src/attachments/attachment_read_service.js";
import type { AttachmentStorageRetryWait } from "../src/attachments/attachment_storage_retry.js";

const asset: AttachmentAssetRow = {
  id: "attachment-a",
  storageKey: "private/object-a",
  storagePurpose: "attachment",
  storageEndpoint: "https://r2.example.test",
  storageBucket: "private-attachments",
  ownerKind: "user_email",
  ownerKey: "owner@example.com",
  registrationScope: null,
  sourceSessionId: null,
  originalName: "report.txt",
  mimeType: "text/plain",
  byteSize: 8,
  width: null,
  height: null,
  checksumSha256: null,
  uploadStatus: "committed",
};

function makeService(openObject: AttachmentReadObjectStorage["openObject"], retryWait: AttachmentStorageRetryWait = async () => {}) {
  const repository: AttachmentReadRepository = {
    getAsset: async (id) => id === asset.id ? asset : null,
    getLegacyAlias: async () => null,
    getSqlScopeEvidence: async () => null,
    listLegacyCandidateScopes: async () => [],
  };
  const warn = vi.fn();
  const service = createAttachmentReadService({
    repository,
    access: { requireScope: async () => {} },
    resolveReadStorage: async () => ({
      storage: { openObject },
      identity: "binding-id",
      location: { endpoint: asset.storageEndpoint!, bucket: asset.storageBucket! },
    }),
    readPageAttachmentEvidence: async () => null,
    logger: { warn },
    retryWait,
  });
  const read = (signal?: AbortSignal) => service.content(
    { kind: "user", email: "owner@example.com" },
    asset.id,
    { type: "owner" },
    { method: "GET", signal },
  );
  return { read, warn };
}

function connectionError() {
  return new TypeError("fetch failed", { cause: Object.assign(new Error("connection timed out"), { code: "UND_ERR_CONNECT_TIMEOUT" }) });
}

describe("attachment storage read retry", () => {
  it("retries a connection error and logs its cause", async () => {
    const openObject = vi.fn().mockRejectedValueOnce(connectionError()).mockResolvedValueOnce(new Response("12345678"));
    const { read, warn } = makeService(openObject);

    expect(await (await read()).text()).toBe("12345678");
    expect(openObject).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({
      code: "ATTACHMENT_STORAGE_READ_RETRY", attempt: 1, causeCode: "UND_ERR_CONNECT_TIMEOUT",
    }), expect.any(String));
  });

  it("retries two 503 responses", async () => {
    const cancel = vi.fn();
    const failedResponse = () => new Response(new ReadableStream({ cancel }), { status: 503 });
    const openObject = vi.fn().mockResolvedValueOnce(failedResponse())
      .mockResolvedValueOnce(failedResponse()).mockResolvedValueOnce(new Response("12345678"));
    const wait = vi.fn(async (_ms: number) => {});
    const { read } = makeService(openObject, wait);

    expect(await (await read()).text()).toBe("12345678");
    expect(openObject).toHaveBeenCalledTimes(3);
    expect(cancel).toHaveBeenCalledTimes(2);
    expect(wait.mock.calls.map(([ms]) => ms)).toEqual([300, 1000]);
  });

  it("does not retry 404", async () => {
    const openObject = vi.fn().mockResolvedValue(new Response(null, { status: 404 }));
    const { read } = makeService(openObject);

    await expect(read()).rejects.toMatchObject({ code: "ATTACHMENT_OBJECT_NOT_FOUND", statusCode: 404 });
    expect(openObject).toHaveBeenCalledTimes(1);
  });

  it("logs the final error after three failed attempts", async () => {
    const openObject = vi.fn().mockRejectedValue(connectionError());
    const { read, warn } = makeService(openObject);

    await expect(read()).rejects.toMatchObject({ code: "ATTACHMENT_STORAGE_READ_FAILED", message: "Attachment storage read failed", statusCode: 502 });
    expect(openObject).toHaveBeenCalledTimes(3);
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({
      code: "ATTACHMENT_STORAGE_READ_FAILED", attempt: 3, errorName: "TypeError", errorMessage: "fetch failed",
      causeCode: "UND_ERR_CONNECT_TIMEOUT", elapsedMs: expect.any(Number),
    }), expect.any(String));
  });

  it("stops after the caller aborts during retry wait", async () => {
    const controller = new AbortController();
    const openObject = vi.fn().mockRejectedValue(connectionError());
    const { read } = makeService(openObject, async () => { controller.abort(); });

    await expect(read(controller.signal)).rejects.toMatchObject({ statusCode: 502 });
    expect(openObject).toHaveBeenCalledTimes(1);
  });

  it("logs an invalid content length without retrying", async () => {
    const openObject = vi.fn().mockResolvedValue(new Response("12345678", { headers: { "content-length": "7" } }));
    const { read, warn } = makeService(openObject);

    await expect(read()).rejects.toMatchObject({ code: "ATTACHMENT_STORAGE_READ_FAILED", statusCode: 502 });
    expect(openObject).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({
      code: "ATTACHMENT_STORAGE_READ_FAILED", status: 200, reason: expect.any(String),
    }), expect.any(String));
  });
});
