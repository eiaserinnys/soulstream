import { describe, expect, it } from "vitest";
import { buildFetchSessionsUrl } from "./fetch-sessions-url";

describe("buildFetchSessionsUrl", () => {
  it("requests the lean response when no options are provided", () => {
    expect(buildFetchSessionsUrl("/api/sessions")).toBe("/api/sessions?omitLegacySessionList=true");
  });

  it("serializes the existing session list filter contract", () => {
    expect(
      buildFetchSessionsUrl("/api/sessions", {
        sessionType: "claude",
        reviewState: "needs_review",
        offset: 50,
        limit: 25,
        folderId: "folder A/B",
        feedOnly: true,
      }),
    ).toBe(
      "/api/sessions?omitLegacySessionList=true&session_type=claude&review_state=needs_review&offset=50&limit=25&folder_id=folder+A%2FB&feed_only=true",
    );
  });

  it("keeps offset zero out of the query while preserving explicit limit zero", () => {
    expect(
      buildFetchSessionsUrl("/api/sessions", {
        offset: 0,
        limit: 0,
      }),
    ).toBe("/api/sessions?omitLegacySessionList=true&limit=0");
  });

  it("serializes a targeted session summary lookup as repeated session_id params", () => {
    expect(
      buildFetchSessionsUrl("/api/sessions", {
        sessionIds: ["session-a", "session B"],
      }),
    ).toBe("/api/sessions?omitLegacySessionList=true&session_id=session-a&session_id=session+B");
  });
});

it("omits the duplicate legacy list from session requests",()=>{
  expect(new URL(buildFetchSessionsUrl("https://example.test/api/sessions",{sessionIds:["session-a"]})).searchParams.get("omitLegacySessionList")).toBe("true");
});
