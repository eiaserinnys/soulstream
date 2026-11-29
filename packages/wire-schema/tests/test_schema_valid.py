"""schema 자체 유효성 + 메시지 인벤토리 검증.

본 테스트는 src/upstream.schema.json이 JSON Schema Draft 2020-12 유효이며,
설계 명세의 wire·SSE event inventory를 모두 포함하는지 확인한다.
"""

import json
import re
from pathlib import Path

import jsonschema
import pytest

SCHEMA_PATH = Path(__file__).parent.parent / "src" / "upstream.schema.json"
README_PATH = Path(__file__).parent.parent / "src" / "README.md"
GENERATED_TS_PATH = (
    Path(__file__).parent.parent / "generated" / "typescript" / "index.ts"
)
RUNTIME_EVENT_CONTRACT_FIXTURE_PATH = (
    Path(__file__).parent.parent / "fixtures" / "runtime_event_contract.json"
)


def _load_schema() -> dict:
    return json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))


def test_mcp_test_and_preview_command_contracts() -> None:
    schema = _load_schema()
    validator = jsonschema.Draft202012Validator(schema)
    test = {"type": "test_mcp_server", "requestId": "r", "server": {"id": "s", "name": "s", "type": "stdio", "config": {"command": "node"}}}
    preview = {"type": "preview_agent_mcp", "requestId": "r", "agent_id": "a", "mcp_profile_id": "p", "servers": [{"server_id": "s", "name": "s", "type": "stdio"}]}
    assert validator.is_valid(test)
    assert validator.is_valid(preview)
    assert not validator.is_valid({**test, "timeout_ms": 13001})
    assert not validator.is_valid({**preview, "servers": [{"server_id": "s", "name": "s", "type": "stdio", "config": {}}]})


def _event_append_batch_with_effect(effect: dict) -> dict:
    stream_id = "018f47b7-c6de-7d64-9c8d-0b62cbbb2e10"
    return {
        "type": "event_append_batch",
        "protocol_version": 1,
        "stream_id": stream_id,
        "first_seq": 1,
        "events": [
            {
                "stream_id": stream_id,
                "source_seq": 1,
                "session_id": "session-a",
                "event_type": "system_message",
                "payload": {"type": "system_message", "content": "running"},
                "searchable_text": None,
                "created_at": "2026-08-11T00:00:00.000Z",
                "semantic_dedupe_key": "running_transition:session-a:start",
                "session_effect": effect,
                "payload_hash": "a" * 64,
            }
        ],
    }


def _load_runtime_event_contract_fixture() -> dict:
    return json.loads(RUNTIME_EVENT_CONTRACT_FIXTURE_PATH.read_text(encoding="utf-8"))


def _event_append_batch_from_inputs(inputs: list[dict]) -> dict:
    stream_id = "018f47b7-c6de-7d64-9c8d-0b62cbbb2e10"
    return {
        "type": "event_append_batch",
        "protocol_version": 1,
        "stream_id": stream_id,
        "first_seq": 1,
        "events": [
            {
                **input,
                "stream_id": stream_id,
                "source_seq": index,
                "payload_hash": "a" * 64,
            }
            for index, input in enumerate(inputs, start=1)
        ],
    }


def _message_inventory_summary(schema: dict) -> str:
    defs_count = len(schema["$defs"])
    wire_count = len(schema["oneOf"])
    sse_count = defs_count - wire_count
    return f"{defs_count}개 $defs (top-level wire {wire_count} + supporting/SSE {sse_count})"


def _load_generated_string_set(name: str) -> set[str]:
    source = GENERATED_TS_PATH.read_text(encoding="utf-8")
    match = re.search(
        rf"export const {re.escape(name)} = \[(.*?)\] as const;",
        source,
        re.DOTALL,
    )
    assert match is not None, f"generated {name} constant not found"
    entries = match.group(1).rstrip()
    if entries.endswith(","):
        entries = entries[:-1]
    return set(json.loads(f"[{entries}]"))


def test_schema_is_valid_draft_2020_12() -> None:
    schema = _load_schema()
    # check_schema는 위반 시 SchemaError를 raise한다.
    jsonschema.Draft202012Validator.check_schema(schema)


def test_persistent_jev_observation_accepts_extensions_and_optional_score_details() -> None:
    schema = _load_schema()
    observation_schema = {
        "$schema": schema["$schema"],
        "$defs": schema["$defs"],
        "$ref": "#/$defs/PersistentJevObservation",
    }
    validator = jsonschema.Draft202012Validator(observation_schema)
    observation = {
        "input_id": "input-1",
        "selected": [{
            "kind": "session",
            "session_id": "session-1",
            "label": "Prior session",
            "line": "A relevant summary",
            "score": 3,
            "raw_score": 2.65,
            "sources": ["search"],
        }],
        "candidate_counts": {
            "turn_summaries": 1,
            "cards": 1,
            "search_sessions": 1,
            "recent_completed_sessions": 0,
        },
        "model": "jev-latest",
        "latency_ms": 20,
        "top_raw_score": 2.65,
    }
    # The stored older shape remains valid.
    validator.validate(observation)
    extended = {
        **observation,
        "future_observation_key": True,
        "selected": [{**observation["selected"][0], "future_candidate_key": "ignored"}],
        "candidate_counts": {**observation["candidate_counts"], "future_count": 5},
        "unselected_top": [
            {"kind": "turn_summary", "label": "T2", "raw_score": 1.9},
            {"kind": "session", "label": "Other session", "raw_score": 1.8, "sources": ["search"]},
        ],
        "top_raw_scores": {
            "turn_summaries": 1.9,
            "cards": None,
            "search_sessions": 2.65,
            "recent_completed_sessions": 2.65,
            "future_kind": 2,
        },
    }
    validator.validate(extended)

    invalid_observations = [
        {**observation, "unselected_top": [{"kind": "unknown", "label": "bad", "raw_score": 1}]},
        {**observation, "unselected_top": [{"kind": "card", "label": "bad", "raw_score": 3.1}]},
        {**observation, "top_raw_scores": {"turn_summaries": 3.1, "cards": None, "search_sessions": None, "recent_completed_sessions": None}},
    ]
    for invalid_observation in invalid_observations:
        with pytest.raises(jsonschema.ValidationError):
            validator.validate(invalid_observation)


def test_sse_error_declares_current_turn_retry_separately_from_future_recovery() -> None:
    properties = _load_schema()["$defs"]["SSEEventError"]["properties"]

    assert properties["message"]["type"] == "string"
    assert properties["fatal"]["type"] == "boolean"
    assert properties["will_retry"]["type"] == "boolean"
    assert properties["recoverable"]["type"] == "boolean"
    assert properties["recovery_hint"]["type"] == "string"
    assert properties["error_info"] == {}
    assert properties["additional_details"] == {}
    assert properties["thread_id"]["type"] == "string"
    assert properties["turn_id"]["type"] == "string"


def test_schema_top_level_keys() -> None:
    schema = _load_schema()
    assert schema["$schema"] == "https://json-schema.org/draft/2020-12/schema"
    assert "$defs" in schema
    assert "oneOf" in schema
    assert schema["discriminator"]["propertyName"] == "type"


def test_shared_contract_inventories_match_generated_types() -> None:
    schema = _load_schema()
    shared_inventories = {
        "x-soulstream-session-timeline-event-types": "SESSION_TIMELINE_EVENT_TYPES",
        "x-soulstream-session-statuses": "SESSION_STATUSES",
        "x-soulstream-caller-info-sources": "CALLER_INFO_SOURCES",
        "x-soulstream-card-statuses": "CARD_STATUSES",
        "x-soulstream-board-item-types": "BOARD_ITEM_TYPES",
    }

    for schema_key, generated_name in shared_inventories.items():
        values = schema[schema_key]
        assert len(values) == len(set(values))
        assert set(values) == _load_generated_string_set(generated_name)

    timeline_types = schema["x-soulstream-session-timeline-event-types"]
    sse_types = _load_generated_string_set("SSE_EVENT_TYPES")
    assert set(timeline_types) <= sse_types
    assert "system" not in timeline_types

    caller_sources = schema["x-soulstream-caller-info-sources"]
    assert schema["$defs"]["CallerInfoSource"]["enum"] == caller_sources
    assert "execute-proxy" in caller_sources
    assert "channel_observer" in caller_sources

    session_updated = schema["$defs"]["SessionUpdated"]
    assert "status" in session_updated["required"]
    assert session_updated["properties"]["status"]["$ref"] == "#/$defs/SessionLifecycleStatus"
    assert "initializing" in schema["$defs"]["SessionLifecycleStatus"]["enum"]
    assert "unknown" in schema["x-soulstream-session-statuses"]

    for command in ("CreateSession", "Intervene"):
        assert schema["$defs"][command]["properties"]["caller_info"]["$ref"] == "#/$defs/CallerInfo"


def test_text_snapshot_generated_type_keeps_required_stream_fields() -> None:
    generated = GENERATED_TS_PATH.read_text(encoding="utf-8")

    assert "streamIdentity: string" in generated
    assert "text: string | null" in generated
    assert "updatedAt: string" in generated
    assert "truncated: boolean" in generated
    assert "resetRequired: boolean" in generated


def test_intervene_ack_preserves_an_unknown_delivery_verdict() -> None:
    schema = _load_schema()
    frame = {
        "type": "intervene_ack",
        "requestId": "request-unknown",
        "status": "ok",
        "outcome": "unknown",
        "agentSessionId": "session-a",
        "delivered": None,
        "consumeWhen": None,
        "reason": "verdict_unknown",
    }

    jsonschema.Draft202012Validator(schema).validate(frame)
    assert '"unknown"' in GENERATED_TS_PATH.read_text(encoding="utf-8")


def test_event_append_batch_accepts_running_transition_effect() -> None:
    schema = _load_schema()
    frame = _event_append_batch_with_effect(
        {
            "kind": "running_transition",
            "review_state": "none",
            "expected_terminal_event_id": 42,
            "updated_at": "2026-08-11T00:00:00.000Z",
        }
    )

    jsonschema.Draft202012Validator(schema).validate(frame)
    assert 'kind: "running_transition"' in GENERATED_TS_PATH.read_text(
        encoding="utf-8"
    )


def test_event_append_batch_rejects_unknown_running_transition_field() -> None:
    schema = _load_schema()
    frame = _event_append_batch_with_effect(
        {
            "kind": "running_transition",
            "review_state": "none",
            "updated_at": "2026-08-11T00:00:00.000Z",
            "unexpected": True,
        }
    )

    with pytest.raises(jsonschema.ValidationError):
        jsonschema.Draft202012Validator(schema).validate(frame)


def test_runtime_event_contract_fixture_matches_schema_and_generated_types() -> None:
    schema = _load_schema()
    fixture = _load_runtime_event_contract_fixture()
    validator = jsonschema.Draft202012Validator(schema)
    batch = _event_append_batch_from_inputs(fixture["eventAppendInputs"])

    validator.validate(batch)
    validator.validate({
        **fixture["eventAppendAck"],
        "stream_id": batch["stream_id"],
    })
    validator.validate({
        "type": "event",
        "agentSessionId": "session-contract",
        "event": fixture["textSnapshot"],
    })

    generated_typescript = GENERATED_TS_PATH.read_text(encoding="utf-8")
    assert "interface SSEEventTextSnapshot" in generated_typescript
    assert "canonical_execution_ownership" in generated_typescript
    assert "last_assistant_text" in generated_typescript


def test_schema_has_all_message_types() -> None:
    schema = _load_schema()
    defs = schema["$defs"]

    wire_types = {
        "NodeRegister",
        "NodeRegisterAck",
        "AppHeartbeatPing",
        "AppHeartbeatPong",
        "SessionCreated",
        "SessionEventEnvelope",
        "EventAppendBatch",
        "EventAppendAck",
        "SessionsUpdate",
        "RunnerInventory",
        "HealthStatus",
        "SessionUpdated",
        "SessionDeleted",
        "ErrorMessage",
        "InterveneAck",
        "EnsureSessionRunningAck",
        "InterruptSessionAck",
        "DeleteSessionAck",
        "RespondAck",
        "ToolApprovalAck",
        "RealtimeCallCreated",
        "RealtimeEventAck",
        "RealtimeToolApprovalAck",
        "UploadAttachmentResult",
        "UploadAttachmentStartAck",
        "UploadAttachmentChunkAck",
        "UploadAttachmentAbortAck",
        "DeleteSessionAttachmentsResult",
        "DownloadAttachmentResult",
        "ReadAttachmentSourceResult",
        "WorkspaceSnapshot",
        "WorkspaceFileRead",
        "WorkspaceSnapshotResult",
        "WorkspaceFileReadResult",
        "WorkspaceFileDiff",
        "WorkspaceFileDiffResult",
        "CreateSession",
        "CreateCardOrchestrationDecision",
        "PrepareCardOrchestrationDecision",
        "Intervene",
        "EnsureSessionRunning",
        "InterruptSession",
        "DeleteSession",
        "Respond",
        "ApproveTool",
        "RejectTool",
        "RealtimeCreateCall",
        "RealtimeEvent",
        "RealtimeResolveToolApproval",
        "ListSessions",
        "ListRunnerInventory",
        "ImportAttachmentFromUrl",
        "UploadAttachment",
        "UploadAttachmentStart",
        "UploadAttachmentChunk",
        "UploadAttachmentFinish",
        "UploadAttachmentAbort",
        "DeleteSessionAttachments",
        "DownloadAttachment",
        "ReadAttachmentSource",
        "PlanAgentProfileUpdate",
        "ApplyAgentProfileUpdate",
        "ListAgentsConfigSnapshots",
        "RollbackAgentsConfig",
        "HealthCheck",
        "SubscribeEvents",
        "ClaudeAuthStatus",
        "ClaudeAuthSetToken",
        "ClaudeAuthDeleteToken",
        "ClaudeAuthGetUsage",
        "ClaudeAuthGetProfile",
        "ClaudeAuthAccountsList",
        "ClaudeAuthAccountUpdate",
        "ClaudeAuthAccountDelete",
        "ClaudeAuthLoginStart",
        "ClaudeAuthLoginStatus",
        "ClaudeAuthLoginSubmitCode",
        "ClaudeAuthLoginCancel",
        "ClaudeCentralPoolSync",
        "McpCentralSync",
        "McpTestServer",
        "McpPreviewAgent",
        "ClaudeRuntimeListTasks",
        "ClaudeRuntimeTaskOutput",
        "ClaudeRuntimeStopTask",
        "ClaudeRuntimeBackgroundTasks",
        "ClaudeRuntimeListSchedules",
        "ClaudeRuntimeDeleteSchedule",
        "ProviderUsageGet",
        "ReflectBrief",
        "AcknowledgeSessionReview",
        "AcknowledgeSessionReviewAck",
        "SetPersistentSessionSettings",
        "PersistentSessionSettingsUpdated",
        "ApplyPersistentSessionInstructions",
        "PersistentSessionInstructionsApplied",
        "NodeControlRegister",
        "NodeControlRegisterAck",
        "NodeControlReady",
        "NodeControlReadyAck",
        "ControlAdmissionAck",
        "ControlResult",
        "ControlResultAck",
        "ControlAckMetric",
    }
    assert len(wire_types) == 104

    sse_types = {
        "SSEEventInit",
        "SSEEventProgress",
        "SSEEventSession",
        "SSEEventInterventionSent",
        "SSEEventSessionNotification",
        "SSEEventUserMessage",
        "SSEEventAssistantMessage",
        "SSEEventInputRequest",
        "SSEEventInputRequestExpired",
        "SSEEventInputRequestResponded",
        "SSEEventDebug",
        "SSEEventComplete",
        "SSEEventError",
        "SSEEventCredentialAlert",
        "SSEEventSessionEnded",
        "SSEEventThinking",
        "SSEEventTextStart",
        "SSEEventTextDelta",
        "SSEEventTextEnd",
        "SSEEventTextSnapshot",
        "SSEEventToolStart",
        "SSEEventToolResult",
        "SSEEventToolApprovalRequested",
        "SSEEventToolApprovalResolved",
        "SSEEventRealtimeStatus",
        "SSEEventRealtimeTranscript",
        "SSEEventResult",
        "SSEEventPromptSuggestion",
        "SSEEventSubagentStart",
        "SSEEventSubagentStop",
        "SSEEventClaudeRuntimeSessionState",
        "SSEEventClaudeRuntimeTaskStarted",
        "SSEEventClaudeRuntimeTaskCreated",
        "SSEEventClaudeRuntimeTaskUpdated",
        "SSEEventClaudeRuntimeTaskProgress",
        "SSEEventClaudeRuntimeTaskCompleted",
        "SSEEventClaudeRuntimeTaskNotification",
        "SSEEventClaudeRuntimeNotification",
        "SSEEventClaudeRuntimeRemoteTrigger",
        "SSEEventClaudeRuntimeTranscriptMirrorError",
        "SSEEventClaudeRuntimeHookEvent",
        "SSEEventClaudeRuntimeModeState",
        "SSEEventClaudeRuntimeScheduleUpdated",
        "SSEEventClaudeRuntimeScheduleDeleted",
        "SSEEventFolderUpdated",
        "SSEEventCustomViewUpdated",
        "SSEEventContextUsage",
        "SSEEventContextManifest",
        "SSEEventGenerationStarted",
        "SSEEventInputMaterialManifest",
        "SSEEventUsageObservation",
        "SSEEventCompact",
        "SSEEventHistorySync",
        "SSEEventAssistantError",
        "SSEEventTurnSummary",
        "SSEEventAwaySummary",
    }
    assert len(sse_types) == 56, (
        "SSE event $defs 56종."
    )

    expected = wire_types | sse_types
    missing = expected - set(defs.keys())
    assert not missing, f"Missing $defs: {sorted(missing)}"


def test_documented_message_inventory_counts_match_schema() -> None:
    schema = _load_schema()
    expected = _message_inventory_summary(schema)

    assert expected in README_PATH.read_text(encoding="utf-8")
    assert expected in GENERATED_TS_PATH.read_text(encoding="utf-8")


def test_every_persisted_event_has_an_explicit_durability_class() -> None:
    schema = _load_schema()
    durability = schema["x-soulstream-event-durability"]
    persistence_only_event_types = set(
        schema["x-soulstream-persistence-only-event-types"]
    )
    sse_event_types = {
        definition["properties"]["type"]["const"]
        for name, definition in schema["$defs"].items()
        if name.startswith("SSEEvent")
    }

    assert len(sse_event_types) == 60
    assert persistence_only_event_types == {"metadata"}
    assert persistence_only_event_types.isdisjoint(sse_event_types)
    assert set(durability) == sse_event_types | persistence_only_event_types
    assert set(durability.values()) == {"durable", "transient"}
    assert {
        event_type
        for event_type, classification in durability.items()
        if classification == "transient"
    } == {"text_start", "text_delta", "text_end", "text_snapshot"}


def test_usage_execution_context_events_are_durable_and_not_timeline_events() -> None:
    schema = _load_schema()
    definitions = schema["$defs"]
    event_union = definitions["SessionEventEnvelope"]["properties"]["event"]["oneOf"]
    event_refs = {item["$ref"] for item in event_union}
    timeline = set(schema["x-soulstream-session-timeline-event-types"])
    persistence_only = set(schema["x-soulstream-persistence-only-event-types"])

    for definition_name, event_type in (
        ("SSEEventInputMaterialManifest", "input_material_manifest"),
        ("SSEEventUsageObservation", "usage_observation"),
    ):
        definition = definitions[definition_name]
        assert f"#/$defs/{definition_name}" in event_refs
        assert definition["properties"]["type"]["const"] == event_type
        assert schema["x-soulstream-event-durability"][event_type] == "durable"
        assert event_type not in timeline
        assert event_type not in persistence_only

    required_event_fields = {"type", "schema_version", "timestamp", "output_command_id", "input_id", "usage_snapshot"}
    for definition_name in ("SSEEventInputMaterialManifest", "SSEEventUsageObservation"):
        assert required_event_fields <= set(definitions[definition_name]["required"])

    for definition_name in ("SSEEventComplete", "SSEEventResult", "SSEEventError"):
        properties = definitions[definition_name]["properties"]
        assert properties["output_command_id"]["type"] == "string"
        assert properties["input_id"]["type"] == ["string", "null"]
        assert "output_command_id" not in definitions[definition_name]["required"]
        assert properties["usage_snapshot"]["$ref"] == "#/$defs/UsageSnapshotV1"
        assert "input_id" not in definitions[definition_name]["required"]
        assert "usage_snapshot" not in definitions[definition_name]["required"]

    event_type_schema = definitions["EventAppendBatch"]["properties"]["events"]["items"]["properties"]["event_type"]
    assert event_type_schema["type"] == "string"
    assert event_type_schema["minLength"] == 1
    assert "enum" not in event_type_schema

    snapshot = {
        "schema_version": 1,
        "backend": "opencode",
        "provider": "deepseek",
        "preset_id": "opencode-deepseek-v4.1-flash-free",
        "requested_model": "opencode/deepseek-v4.1-flash-free",
        "provider_attribution": "configured_alias",
    }
    execution_input = {
        "schema_version": 1,
        "command_id": "command-1",
        "input_id": None,
        "scope": "newly_observed_material",
        "stage": "prepared",
        "resumed": False,
        "replayed": False,
        "scope_match": "unverified",
        "non_comparable_reasons": ["material_breakdown_unavailable"],
        "estimate_method": "utf16_chars_div4_ceil_v1",
        "parts": None,
    }
    manifest_event = {
        "type": "input_material_manifest",
        "schema_version": 1,
        "timestamp": 1,
        "output_command_id": "command-1",
        "input_id": None,
        "usage_snapshot": snapshot,
        "execution_input": execution_input,
    }
    observation_event = {
        "type": "usage_observation",
        "schema_version": 1,
        "timestamp": 1,
        "output_command_id": "command-1",
        "input_id": None,
        "usage_snapshot": snapshot,
        "model": None,
        "usage_scope": "command_delta",
        "accounting_key": "command-1",
        "outcome": "interrupted",
        "source": "opencode_step_finish",
        "usage": {
            "input_tokens": None,
            "cached_input_tokens": None,
            "cache_write_input_tokens": None,
            "output_tokens": None,
            "reasoning_output_tokens": None,
        },
        "raw_usage": {
            "input": None,
            "output": None,
            "reasoning": None,
            "cache_read": None,
            "cache_write": None,
            "total": None,
        },
    }
    validator = jsonschema.Draft202012Validator(schema)
    for event in (manifest_event, observation_event):
        validator.validate({"type": "event", "agentSessionId": "session-1", "event": event})


def test_context_manifest_event_contract() -> None:
    schema = _load_schema()
    manifest = schema["$defs"]["SSEEventContextManifest"]
    assert manifest["required"] == [
        "type",
        "compiler_version",
        "spec_hash",
        "source_count",
        "total_chars",
        "total_token_estimate",
        "sources",
    ]
    assert manifest["properties"]["type"]["const"] == "context_manifest"
    assert manifest["properties"]["total_token_estimate"]["type"] == ["integer", "null"]
    source = manifest["properties"]["sources"]["items"]
    assert source["properties"]["token_estimate"]["type"] == ["integer", "null"]
    assert source["properties"]["mode"]["enum"] == ["full", "index", "titles"]
    assert source["properties"]["instance"]["enum"] == ["atom", "atom-nl"]
    assert source["properties"]["status"]["enum"] == [
        "ok",
        "empty",
        "error",
        "filtered",
    ]
    assert source["required"] == [
        "id",
        "label",
        "instance",
        "node_id",
        "mode",
        "depth",
        "titles_only",
        "include_ids",
        "priority",
        "never_truncate",
        "chars",
        "token_estimate",
        "status",
        "truncated",
        "anchor_count",
    ]


def test_session_binding_warnings_are_additive_on_created_and_reconnect_rows() -> None:
    schema = _load_schema()
    created = schema["$defs"]["SessionCreated"]["properties"]["session"]["properties"]
    reconnect = schema["$defs"]["SessionsUpdate"]["properties"]["sessions"]["items"]["properties"]
    for properties in (created, reconnect):
        warning = properties["binding_warnings"]
        assert warning["type"] == "array"
        assert warning["items"]["required"] == ["code", "message"]
        assert warning["items"]["properties"]["code"]["enum"] == [
            "PAGE_BINDING_PENDING",
            "PAGE_BINDING_MANUAL_REPAIR",
            "LEGACY_PROJECTION_PENDING",
        ]


def test_node_register_has_supported_backends() -> None:
    """옵션 D Phase A — NodeRegister에 supported_backends 신규 필드가 박혀 있어야 한다."""
    schema = _load_schema()
    node_register = schema["$defs"]["NodeRegister"]
    props = node_register["properties"]
    assert "supported_backends" in props
    assert props["supported_backends"]["type"] == "array"
    assert props["supported_backends"]["items"] == {"type": "string"}
    assert props["supported_backends"]["default"] == ["claude"]


def test_node_register_has_app_heartbeat_capability_contract() -> None:
    schema = _load_schema()
    node_register = schema["$defs"]["NodeRegister"]
    capabilities = node_register["properties"]["capabilities"]
    assert capabilities["additionalProperties"] is True
    assert "app_heartbeat_v1" in capabilities["description"]


def test_app_heartbeat_messages_are_symmetric() -> None:
    schema = _load_schema()
    ping = schema["$defs"]["AppHeartbeatPing"]
    pong = schema["$defs"]["AppHeartbeatPong"]
    assert ping["properties"]["type"] == {"const": "app_heartbeat_ping"}
    assert pong["properties"]["type"] == {"const": "app_heartbeat_pong"}
    assert ping["properties"]["sentAt"]["type"] == "string"
    assert pong["properties"]["sentAt"]["type"] == "string"


def test_create_session_has_reasoning_effort() -> None:
    schema = _load_schema()
    create_session = schema["$defs"]["CreateSession"]
    prop = create_session["properties"]["reasoningEffort"]
    assert prop["type"] == "string"
    # Accept-set, not the selectable set. `minimal` stays readable for rows and
    # clients written before the model catalog became the source of truth;
    # `max`/`ultra` are advertised by real models. What a *new* session may use
    # is decided per-preset by the node's advertised supported_efforts.
    assert prop["enum"] == [
        "minimal",
        "low",
        "medium",
        "high",
        "xhigh",
        "max",
        "ultra",
    ]


def test_create_session_has_model_preset_fallbacks() -> None:
    schema = _load_schema()
    create_session = schema["$defs"]["CreateSession"]
    initial = create_session["properties"]["initial_model_preset"]
    fallbacks = create_session["properties"]["model_preset_fallbacks"]
    assert initial["type"] == "string"
    assert fallbacks["type"] == "array"
    assert fallbacks["items"] == {"type": "string"}


def test_intervene_has_extra_context_items() -> None:
    schema = _load_schema()
    intervene = schema["$defs"]["Intervene"]
    prop = intervene["properties"]["extra_context_items"]
    assert prop["type"] == "array"
    assert prop["items"]["type"] == "object"


def test_interrupt_session_ack_exposes_explicit_failure_contract() -> None:
    schema = _load_schema()
    ack = schema["$defs"]["InterruptSessionAck"]
    assert ack["properties"]["status"]["enum"] == ["ok", "error"]
    assert ack["properties"]["code"]["type"] == "string"
    assert ack["properties"]["message"]["type"] == "string"


def test_oneof_covers_all_wire_messages() -> None:
    schema = _load_schema()
    oneof_refs = {entry["$ref"].rsplit("/", 1)[-1] for entry in schema["oneOf"]}
    wire_types = {
        "NodeRegister",
        "NodeRegisterAck",
        "AppHeartbeatPing",
        "AppHeartbeatPong",
        "SessionCreated",
        "SessionEventEnvelope",
        "EventAppendBatch",
        "EventAppendAck",
        "SessionsUpdate",
        "RunnerInventory",
        "HealthStatus",
        "SessionUpdated",
        "SessionDeleted",
        "ErrorMessage",
        "InterveneAck",
        "EnsureSessionRunningAck",
        "InterruptSessionAck",
        "DeleteSessionAck",
        "RespondAck",
        "ToolApprovalAck",
        "RealtimeCallCreated",
        "RealtimeEventAck",
        "RealtimeToolApprovalAck",
        "UploadAttachmentResult",
        "UploadAttachmentStartAck",
        "UploadAttachmentChunkAck",
        "UploadAttachmentAbortAck",
        "DeleteSessionAttachmentsResult",
        "DownloadAttachmentResult",
        "ReadAttachmentSourceResult",
        "WorkspaceSnapshot",
        "WorkspaceFileRead",
        "WorkspaceSnapshotResult",
        "WorkspaceFileReadResult",
        "WorkspaceFileDiff",
        "WorkspaceFileDiffResult",
        "CreateSession",
        "CreateCardOrchestrationDecision",
        "PrepareCardOrchestrationDecision",
        "Intervene",
        "EnsureSessionRunning",
        "InterruptSession",
        "DeleteSession",
        "Respond",
        "ApproveTool",
        "RejectTool",
        "RealtimeCreateCall",
        "RealtimeEvent",
        "RealtimeResolveToolApproval",
        "ListSessions",
        "ListRunnerInventory",
        "ImportAttachmentFromUrl",
        "UploadAttachment",
        "UploadAttachmentStart",
        "UploadAttachmentChunk",
        "UploadAttachmentFinish",
        "UploadAttachmentAbort",
        "DeleteSessionAttachments",
        "DownloadAttachment",
        "ReadAttachmentSource",
        "PlanAgentProfileUpdate",
        "ApplyAgentProfileUpdate",
        "ListAgentsConfigSnapshots",
        "RollbackAgentsConfig",
        "HealthCheck",
        "SubscribeEvents",
        "ClaudeAuthStatus",
        "ClaudeAuthSetToken",
        "ClaudeAuthDeleteToken",
        "ClaudeAuthGetUsage",
        "ClaudeAuthGetProfile",
        "ClaudeAuthAccountsList",
        "ClaudeAuthAccountUpdate",
        "ClaudeAuthAccountDelete",
        "ClaudeAuthLoginStart",
        "ClaudeAuthLoginStatus",
        "ClaudeAuthLoginSubmitCode",
        "ClaudeAuthLoginCancel",
        "AgentLoginStart",
        "AgentLoginStatus",
        "AgentLoginSubmitCode",
        "AgentLoginCancel",
        "NodeGitStatus",
        "NodeGitIdentitySet",
        "NodeGitSshKeyCreate",
        "NodeGitSshCheck",
        "NodeGitCloneStart",
        "NodeGitCloneStatus",
        "ClaudeCentralPoolSync",
        "McpCentralSync",
        "McpTestServer",
        "McpPreviewAgent",
        "ClaudeRuntimeListTasks",
        "ClaudeRuntimeTaskOutput",
        "ClaudeRuntimeStopTask",
        "ClaudeRuntimeBackgroundTasks",
        "ClaudeRuntimeListSchedules",
        "ClaudeRuntimeDeleteSchedule",
        "ProviderUsageGet",
        "ReflectBrief",
        "AcknowledgeSessionReview",
        "AcknowledgeSessionReviewAck",
        "SetPersistentSessionSettings",
        "PersistentSessionSettingsUpdated",
        "ApplyPersistentSessionInstructions",
        "PersistentSessionInstructionsApplied",
        "NodeControlRegister",
        "NodeControlRegisterAck",
        "NodeControlReady",
        "NodeControlReadyAck",
        "ControlAdmissionAck",
        "ControlResult",
        "ControlResultAck",
        "ControlAckMetric",
    }
    assert oneof_refs == wire_types


def test_plan_agent_profile_update_is_read_only_command() -> None:
    schema = _load_schema()
    command = schema["$defs"]["PlanAgentProfileUpdate"]
    assert command["properties"]["type"]["const"] == "plan_agent_profile_update"
    assert "profile" in command["required"]
    props = command["properties"]
    assert "snapshot_path" not in props
    assert props["include_text_diff"]["default"] is False
    assert props["includeTextDiff"]["default"] is False
    assert "semantic_changes" in props
    assert props["semantic_changes"]["items"]["properties"]["op"]["enum"] == [
        "add_agent",
        "replace_agent",
        "update_agent_atom_contexts",
        "no_change",
    ]
    assert props["text_diff_included"]["type"] == "boolean"
    assert props["comment_preservation"]["enum"] == ["not_preserved"]


def test_known_sse_event_types_completeness() -> None:
    """생성된 TS SSE_EVENT_TYPES, 기대 목록, schema SSE $defs가 일치해야 한다."""
    schema = _load_schema()
    sse_consts = set()
    for name, body in schema["$defs"].items():
        if not name.startswith("SSEEvent"):
            continue
        sse_consts.add(body["properties"]["type"]["const"])

    expected_known = {
        "init",
        "progress",
        "session",
        "intervention_sent",
        "session_notification",
        "system_message",
        "user_message",
        "assistant_message",
        "input_request",
        "input_request_expired",
        "input_request_responded",
        "debug",
        "complete",
        "error",
        "credential_alert",
        "session_ended",
        "thinking",
        "text_start",
        "text_delta",
        "text_end",
        "text_snapshot",
        "tool_start",
        "tool_result",
        "tool_approval_requested",
        "tool_approval_resolved",
        "realtime_status",
        "realtime_transcript",
        "result",
        "prompt_suggestion",
        "subagent_start",
        "subagent_stop",
        "claude_runtime_session_state",
        "claude_runtime_task_started",
        "claude_runtime_task_created",
        "claude_runtime_task_updated",
        "claude_runtime_task_progress",
        "claude_runtime_task_completed",
        "claude_runtime_task_notification",
        "claude_runtime_notification",
        "claude_runtime_remote_trigger",
        "claude_runtime_transcript_mirror_error",
        "claude_runtime_hook_event",
        "claude_runtime_mode_state",
        "claude_runtime_schedule_updated",
        "claude_runtime_schedule_deleted",
        "folder_updated",
        "card_updated",
        "custom_view_updated",
        "context_usage",
        "context_manifest",
        "generation_started",
        "input_material_manifest",
        "usage_observation",
        "compact",
        "history_sync",
        "assistant_error",
        "turn_summary",
        "away_summary",
        "report_timeline",
        "report_timeline_question_closed",
    }
    assert sse_consts == expected_known, (
        f"Missing: {expected_known - sse_consts}, Extra: {sse_consts - expected_known}"
    )
    assert sse_consts == expected_known
    generated_known = _load_generated_string_set("SSE_EVENT_TYPES")
    assert generated_known == expected_known, (
        f"generated Missing: {expected_known - generated_known}, "
        f"generated Extra: {generated_known - expected_known}"
    )


def test_generation_started_event_contract() -> None:
    schema = _load_schema()
    payload = {
        "type": "generation_started",
        "generation": 2,
        "reason": "weekly_headroom",
        "context_reset": True,
        "previous": {"model_preset": "claude-opus", "backend": "claude"},
        "current": {
            "model_preset": "codex-sol",
            "backend": "codex",
            "model": "gpt-6.1-sol",
        },
        "checkpoint": {
            "estimated_tokens": 120,
            "chars": 480,
            "sections": {"state": 80, "story": 100, "summaries": 120, "recent": 180},
            "summarized_through_turn": 4,
            "recent_from_event_id": 21,
            "recent_to_event_id": 28,
            "material_unavailable": True,
        },
        "timestamp": 1731700000,
    }

    jsonschema.Draft202012Validator(schema).validate({
        "type": "event",
        "agentSessionId": "session-generation-started",
        "event": payload,
    })
    null_model_payload = {
        **payload,
        "previous": {**payload["previous"], "model_preset": None},
        "current": {
            **payload["current"],
            "model_preset": None,
            "model": None,
        },
    }
    assert jsonschema.Draft202012Validator(schema).is_valid({
        "type": "event",
        "agentSessionId": "session-generation-started",
        "event": null_model_payload,
    })

    event_definition = schema["$defs"]["SSEEventGenerationStarted"]
    assert event_definition["additionalProperties"] is True
    assert "context_reset" not in event_definition["required"]
    assert event_definition["properties"]["context_reset"]["type"] == "boolean"
    assert jsonschema.Draft202012Validator(schema).is_valid({
        "type": "event",
        "agentSessionId": "session-generation-started",
        "event": {key: value for key, value in payload.items() if key != "context_reset"},
    })
    assert schema["x-soulstream-event-durability"]["generation_started"] == "durable"
    assert "generation_started" in schema["x-soulstream-session-timeline-event-types"]


def test_control_command_inventory_names_are_schema_generated() -> None:
    schema = _load_schema()
    declared = schema.get("x-soulstream-control-command-types")
    assert isinstance(declared, list)
    assert len(declared) == len(set(declared))
    schema_types = {
        body["properties"]["type"]["const"]
        for body in schema["$defs"].values()
        if body.get("properties", {}).get("type", {}).get("const")
    }
    root_types = {
        schema["$defs"][entry["$ref"].split("/")[-1]]["properties"]["type"]["const"]
        for entry in schema["oneOf"]
    }
    assert set(declared) <= schema_types
    assert set(declared) <= root_types
    assert _load_generated_string_set("CONTROL_COMMAND_TYPES") == set(declared)


def test_event_ingress_rejection_codes_are_schema_generated() -> None:
    schema = _load_schema()
    declared = schema.get("x-soulstream-event-ingress-rejection-codes")
    assert isinstance(declared, list)
    assert declared
    assert all(code.startswith("EVENT_INGRESS_") for code in declared)
    assert len(declared) == len(set(declared))
    assert _load_generated_string_set("EVENT_INGRESS_REJECTION_CODES") == set(declared)


def test_antigravity_backend_node_registration() -> None:
    schema = json.loads(SCHEMA_PATH.read_text())
    validator = jsonschema.Draft202012Validator(schema["$defs"]["NodeRegister"]["properties"]["model_presets"]["items"])
    validator.validate({"id": "gemini-3.8-flash", "label": "Gemini - 3.8 Flash", "backend": "antigravity", "available": True, "usage_provider": None})
    assert list(validator.iter_errors({"id": "x", "label": "x", "backend": "unknown", "available": True, "usage_provider": None}))

def test_opencode_backend_node_registration() -> None:
    schema = json.loads(SCHEMA_PATH.read_text())
    validator = jsonschema.Draft202012Validator(schema["$defs"]["NodeRegister"]["properties"]["model_presets"]["items"])
    validator.validate({"id": "opencode-deepseek-v4.1-flash-free", "label": "OpenCode - DeepSeek V4.1 Flash Free", "backend": "opencode", "available": True, "usage_provider": None})
    assert '"opencode"' in GENERATED_TS_PATH.read_text(encoding="utf-8").split("backend:", 1)[1].split(";", 1)[0]

def test_antigravity_usage_provider_is_advertised():
    schema = _load_schema()
    preset = schema["$defs"]["NodeRegister"]["properties"]["model_presets"]["items"]
    assert "antigravity" in preset["properties"]["usage_provider"]["enum"]
    assert 'usage_provider: "claude" | "codex" | "antigravity" | "opencode_go" | null' in GENERATED_TS_PATH.read_text(encoding="utf-8")


def test_opencode_go_usage_provider_is_advertised():
    schema = _load_schema()
    preset = schema["$defs"]["NodeRegister"]["properties"]["model_presets"]["items"]
    assert "opencode_go" in preset["properties"]["usage_provider"]["enum"]
    assert 'usage_provider: "claude" | "codex" | "antigravity" | "opencode_go" | null' in GENERATED_TS_PATH.read_text(encoding="utf-8")


def test_attachment_identity_fields_are_optional_on_commands_and_events() -> None:
    schema = _load_schema()
    validator = jsonschema.Draft202012Validator(schema)
    binding = {"attachment_id": "asset-1", "node_id": "node-1", "path": "inbox/a.png"}

    commands = [
        {
            "type": "create_session",
            "prompt": "hi",
            "attachment_ids": ["asset-1"],
            "attachment_bindings": [binding],
        },
        {
            "type": "intervene",
            "agentSessionId": "session-a",
            "text": "hi",
            "attachment_ids": ["asset-1"],
            "attachment_bindings": [binding],
        },
        {
            "type": "ensure_session_running",
            "agentSessionId": "session-a",
            "text": "hi",
            "delivery_id": "delivery-1",
            "attachment_ids": ["asset-1"],
            "attachment_bindings": [binding],
        },
    ]
    for command in commands:
        # The fields are optional; rows without them stay valid.
        validator.validate({key: value for key, value in command.items() if not key.startswith("attachment_")})
        validator.validate(command)

    for event_type in ("user_message", "intervention_sent"):
        validator.validate({
            "type": "event",
            "agentSessionId": "session-a",
            "event": {
                "type": event_type,
                "user": "User",
                "text": "hi",
                "attachment_ids": ["asset-1"],
                "attachment_count": 1,
            },
        })

    for command in commands:
        # A binding entry with a wrong field type is rejected.
        with pytest.raises(jsonschema.ValidationError):
            validator.validate({
                **command,
                "attachment_bindings": [{"attachment_id": 5, "node_id": "node-1", "path": "inbox/a.png"}],
            })
        # A binding entry with an extra field is rejected (additionalProperties: false).
        with pytest.raises(jsonschema.ValidationError):
            validator.validate({
                **command,
                "attachment_bindings": [{**binding, "credential": "secret"}],
            })

    for name in ("CreateSession", "Intervene", "EnsureSessionRunning"):
        props = schema["$defs"][name]["properties"]
        assert props["attachment_ids"] == {"type": "array", "items": {"type": "string"}}
        binding_items = props["attachment_bindings"]["items"]
        assert binding_items["required"] == ["attachment_id", "node_id", "path"]
        assert binding_items["additionalProperties"] is False

    for name in ("SSEEventUserMessage", "SSEEventInterventionSent"):
        props = schema["$defs"][name]["properties"]
        assert props["attachment_ids"] == {"type": "array", "items": {"type": "string"}}
        assert props["attachment_count"] == {"type": "integer", "minimum": 0}



def test_workspace_file_commands_accept_optional_expected_root() -> None:
    schema = _load_schema()
    for name in ("WorkspaceFileRead", "WorkspaceFileDiff"):
        definition = schema["$defs"][name]
        assert definition["properties"]["expected_root"] == {"type": "string"}
        assert "expected_root" not in definition["required"]
        assert definition["additionalProperties"] is True


def test_workspace_file_results_accept_optional_root_confirmation() -> None:
    schema = _load_schema()
    for name in ("WorkspaceFileReadResult", "WorkspaceFileDiffResult"):
        definition = schema["$defs"][name]
        assert definition["properties"]["root_checked"] == {"const": True}
        assert "root_checked" not in definition["required"]


def test_mcp_central_sync_requires_both_snapshots_and_no_mode() -> None:
    schema = _load_schema()
    validator = jsonschema.Draft202012Validator(schema)
    snapshot = {"registry": {"servers": []}, "profiles": {"profiles": []}, "agent_bindings": {}}
    request = {"type": "mcp_central_sync", "requestId": "req", "revision": 1,
               "runtime": snapshot, "display": snapshot}
    validator.validate(request)
    for invalid in [{**request, "mode": "central"}, {**request, "revision": -1},
                    {key: value for key, value in request.items() if key != "display"}]:
        with pytest.raises(jsonschema.ValidationError):
            validator.validate(invalid)
    assert "mcp_local_export" not in schema["x-soulstream-control-command-types"]


NODE_GIT_COMMANDS = {
    "node_git_status": ("NodeGitStatus", "NodeGitSetupSnapshot"),
    "node_git_identity_set": ("NodeGitIdentitySet", "NodeGitSetupSnapshot"),
    "node_git_ssh_key_create": ("NodeGitSshKeyCreate", "NodeGitSetupSnapshot"),
    "node_git_ssh_check": ("NodeGitSshCheck", "NodeGitSshCheckResult"),
    "node_git_clone_start": ("NodeGitCloneStart", "NodeGitCloneJob"),
    "node_git_clone_status": ("NodeGitCloneStatus", "NodeGitCloneJob"),
}

_CLONE_JOB = {
    "clone_id": "c1",
    "repo_name": "repo",
    "url": "git@github.com:a/b.git",
    "state": "running",
    "error": None,
    "started_at": "2026-11-27T00:00:00.000Z",
    "finished_at": None,
}
_SNAPSHOT = {
    "identity": {"name": None, "email": None},
    "ssh": {"state": "missing", "key_path": "/home/u/.ssh/id_ed25519", "public_key": None},
    "projects": {"state": "ready", "root": "/p", "repos": [
        {"name": "repo", "origin_url": None, "branch": None, "dirty": False}
    ]},
    "clone": _CLONE_JOB,
}


def test_node_git_command_contracts() -> None:
    schema = _load_schema()
    validator = jsonschema.Draft202012Validator(schema)
    assert set(NODE_GIT_COMMANDS) <= set(schema["x-soulstream-control-command-types"])
    capabilities = schema["$defs"]["NodeRegister"]["properties"]["capabilities"]["properties"]
    assert capabilities["node_git_setup_v1"]["type"] == "boolean"

    requests = {
        "node_git_status": {},
        "node_git_identity_set": {"name": "A", "email": "a@b.c"},
        "node_git_ssh_key_create": {},
        "node_git_ssh_check": {"host": "github.com"},
        "node_git_clone_start": {"url": "git@github.com:a/b.git", "repo_name": "b"},
        "node_git_clone_status": {"clone_id": "c1"},
    }
    ssh_result = {"host": "github.com", "ok": True, "reason": "connected", "output": "Hi x!"}
    data = {"NodeGitSetupSnapshot": _SNAPSHOT, "NodeGitSshCheckResult": ssh_result,
            "NodeGitCloneJob": _CLONE_JOB}
    for command_type, (def_name, data_name) in NODE_GIT_COMMANDS.items():
        request = {"type": command_type, "requestId": "r", **requests[command_type]}
        assert validator.is_valid(request), command_type
        success = {**request, "success": True, "data": data[data_name]}
        assert validator.is_valid(success), command_type
        failure = {**request, "success": False,
                   "error": {"code": "invalid_request", "message": "m", "field": "name"}}
        assert validator.is_valid(failure), command_type
        assert schema["$defs"][def_name]["properties"]["type"] == {"const": command_type}
        assert not validator.is_valid({**success, "data": {"unknown": 1}}), command_type
        assert not validator.is_valid({**failure, "error": {"code": "x", "message": "m", "field": "bad"}})

    for command_type, missing in [("node_git_identity_set", "email"), ("node_git_ssh_check", "host"),
                                  ("node_git_clone_start", "url"), ("node_git_clone_status", "clone_id")]:
        request = {"type": command_type, "requestId": "r", **requests[command_type]}
        request.pop(missing)
        assert not validator.is_valid(request), (command_type, missing)
