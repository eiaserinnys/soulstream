import type { ImportAttachmentFromUrl } from "@soulstream/wire-schema";
import {
  commandRequestId,
  dispatchErrorFrom,
  runCommand,
  type CommandHandlerMap,
  type CommandLike,
  type SendFn,
} from "./command_family.js";
import {
  AttachmentCommandError,
  AttachmentCommands,
} from "./attachment_commands.js";

interface AttachmentCmd extends CommandLike {
  session_id?: string;
  filename?: string;
  content_type?: string;
  content_b64?: string;
  upload_id?: string;
  expected_size?: number;
  chunk_index?: number;
  path?: string;
}

interface AttachmentCommandFamilyDeps {
  send: SendFn;
  attachmentCommands: AttachmentCommands;
}

type AttachmentCall = (commands: AttachmentCommands, requestId: string, cmd: AttachmentCmd) => Promise<unknown>;

const ATTACHMENT_CALLS: Record<string, AttachmentCall> = {
  upload_attachment: (c, requestId, m) =>
    c.upload({ requestId, sessionId: m.session_id, filename: m.filename, contentType: m.content_type, contentB64: m.content_b64 }),
  upload_attachment_start: (c, requestId, m) =>
    c.startUpload({
      requestId, uploadId: m.upload_id, sessionId: m.session_id, filename: m.filename,
      contentType: m.content_type, expectedSize: m.expected_size,
    }),
  upload_attachment_chunk: (c, requestId, m) =>
    c.appendUploadChunk({ requestId, uploadId: m.upload_id, chunkIndex: m.chunk_index, contentB64: m.content_b64 }),
  upload_attachment_finish: (c, requestId, m) => c.finishUpload({ requestId, uploadId: m.upload_id }),
  upload_attachment_abort: (c, requestId, m) => c.abortUpload({ requestId, uploadId: m.upload_id }),
  delete_session_attachments: (c, requestId, m) => c.deleteSessionAttachments({ requestId, sessionId: m.session_id }),
  download_attachment: (c, requestId, m) => c.download({ requestId, path: m.path }),
  read_attachment_source: (c, requestId, m) => c.readSource({ requestId, path: m.path }),
};

export function createAttachmentCommandFamily(
  deps: AttachmentCommandFamilyDeps,
): CommandHandlerMap {
  const convert = dispatchErrorFrom(AttachmentCommandError);
  const family: CommandHandlerMap = {
    import_attachment_from_url: (cmd) => {
      const message = cmd as ImportAttachmentFromUrl;
      return runCommand(deps.send, cmd, "ifRequestId", () =>
        deps.attachmentCommands.importFromUrl({
          requestId: commandRequestId(cmd),
          uploadId: message.upload_id, sessionId: message.session_id,
          filename: message.filename, contentType: message.content_type,
          expectedSize: message.expected_size, downloadUrl: message.download_url,
        }), convert);
    },
  };
  for (const [type, call] of Object.entries(ATTACHMENT_CALLS)) {
    family[type] = (cmd) =>
      runCommand(deps.send, cmd, "ifRequestId",
        () => call(deps.attachmentCommands, commandRequestId(cmd), cmd as AttachmentCmd), convert);
  }
  return family;
}
