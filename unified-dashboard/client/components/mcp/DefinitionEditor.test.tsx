/** @vitest-environment jsdom */
import { act, useState } from "react";
import { expect, it, vi } from "vitest";
import { DefinitionEditor, McpValueUnit } from "./DefinitionEditor";
import { newUnit, readDefinition } from "../../../../packages/wire-schema/src/agent_profile_mcp_definition";
import { createDomView } from "../../tests/dom_test_helpers";

it("앞 줄을 빼도 뒤 줄의 값 교체는 뒤 줄 비밀에 적용된다", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const updates = vi.fn();
  const { container: host, root } = createDomView();
  function Sample() {
    const [draft, setDraft] = useState(() =>
      readDefinition({
        type: "streamable_http",
        config: {
          url: "https://example.invalid",
          headers: { First: "{{secret:first}}", Second: "{{secret:second}}" },
        },
      }),
    );
    return (
      <DefinitionEditor
        value={draft}
        secretNames={["first", "second"]}
        onChange={setDraft}
        onSecretValue={updates}
      />
    );
  }
  try {
    await act(async () => root.render(<Sample />));
    const buttons = (text: string) =>
      [...host.querySelectorAll("button")].filter(
        (button) => button.textContent === text,
      );
    await act(async () => buttons("값 교체")[1].click());
    await act(async () => buttons("줄 빼기")[0].click());
    const input = host.querySelector(
      "input[type=password]",
    ) as HTMLInputElement;
    expect(input).not.toBeNull();
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(input, "obviously-fake-value");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(updates).toHaveBeenLastCalledWith(
      expect.any(String),
      "second",
      "obviously-fake-value",
    );
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("노드 덮어쓰기 값은 공유 비밀을 교체하지 않고 그 정의에 넣는다", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const changes = vi.fn();
  const shared = vi.fn();
  const { container: host, root } = createDomView();
  try {
    await act(async () =>
      root.render(
        <McpValueUnit
          unit={newUnit({
            kind: "header",
            name: "Authorization",
            value: "Bearer {{secret:shared}}",
          })}
          isolateValue
          secretNames={["shared"]}
          onChange={changes}
          onRemove={() => undefined}
          onSecretValue={shared}
        />,
      ),
    );
    await act(async () =>
      [...host.querySelectorAll("button")]
        .find((button) => button.textContent === "값 교체")!
        .click(),
    );
    const input = host.querySelector(
      "input[type=password]",
    ) as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(input, "obviously-fake-value");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(changes).toHaveBeenLastCalledWith(
      expect.objectContaining({ value: "Bearer obviously-fake-value" }),
    );
    expect(shared).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("stdio 명령을 새로 입력하면 숨은 full_command를 제거한다", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const changes = vi.fn();
  const { container: host, root } = createDomView();
  try {
    const draft = readDefinition({
      type: "stdio",
      config: { full_command: "fake-original-command" },
    });
    await act(async () =>
      root.render(
        <DefinitionEditor
          value={draft}
          secretNames={[]}
          onChange={changes}
          onSecretValue={() => undefined}
        />,
      ),
    );
    const input = [...host.querySelectorAll("input")].find((element) =>
      element.closest("label")?.textContent?.includes("command"),
    )!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(input, "fake-new-command");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(changes).toHaveBeenCalledWith(
      expect.objectContaining({ config: { command: "fake-new-command" } }),
    );
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it.each([
  ["streamable_http", "stdio", "env"],
  ["stdio", "streamable_http", "header"],
] as const)("%s에서 %s로 바꾼 뒤 줄을 더하면 %s다", async (initial, next, kind) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const changes = vi.fn();
  const { container: host, root } = createDomView();
  const editor = (type: "streamable_http" | "stdio") => (
    <DefinitionEditor
      value={readDefinition({ type, config: {} })}
      secretNames={[]}
      onChange={changes}
      onSecretValue={() => undefined}
    />
  );
  try {
    await act(async () => root.render(editor(initial)));
    await act(async () => root.render(editor(next)));
    await act(async () =>
      [...host.querySelectorAll("button")]
        .find((button) => button.textContent === "줄 더하기")!
        .click(),
    );
    expect(changes).toHaveBeenCalledWith(
      expect.objectContaining({ units: [expect.objectContaining({ kind })] }),
    );
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("opts HTTP entries in explicitly and clears the opt-in when switching to stdio", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("PointerEvent", MouseEvent);
  const { container, root } = createDomView();
  const changed = vi.fn();
  function Sample() {
    const [draft, setDraft] = useState(() => readDefinition({
      type: "streamable_http", config: { url: "https://atom.example.test/mcp" },
    }));
    return <DefinitionEditor value={draft} secretNames={[]} onChange={next => {
      changed(next);
      setDraft(next);
    }} onSecretValue={() => {}} />;
  }
  try {
    await act(async () => root.render(<Sample />));
    const optIn = () => container.querySelector<HTMLElement>('[role="switch"]')!;
    expect(optIn().getAttribute("aria-checked")).toBe("false");
    await act(async () => optIn().click());
    expect(optIn().getAttribute("aria-checked")).toBe("true");
    expect(changed.mock.lastCall?.[0].config.allow_in_sandbox).toBe(true);
    const transport = container.querySelector("select")!;
    await act(async () => {
      transport.value = "stdio";
      transport.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(optIn().hasAttribute("data-disabled")).toBe(true);
    expect(optIn().getAttribute("aria-checked")).toBe("false");
    expect(changed.mock.lastCall?.[0].config.allow_in_sandbox).toBeUndefined();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
