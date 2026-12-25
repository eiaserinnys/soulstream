import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Checkbox, FrameLoading, type UsageSummarySnapshot } from "@seosoyoung/soul-ui";
import { Menu, MenuTrigger, MenuPopup, MenuItem } from "../../../packages/soul-ui/src/components/ui/menu";
import { backends, inventory, key, type Backend, type Level, type Rule, type Target } from "./backend-rules";

const levels = ["use", "manage"] as const;
const rowSelector = "[data-rule-row]";
/** Checkboxes stay mounted when a rule changes, so focus moves to the row's first button instead. */
const liveButton = 'button:not(:disabled):not([role="checkbox"])';

/** Loads the accounts, and says for each backend whether every source answered: only then is a missing account disconnected. */
async function loadAccounts(request: typeof fetch, central: string) {
  let nodes: UsageSummarySnapshot["nodes"] | undefined;
  const list = await inventory(async (url, init) => {
    const response = await request(url, init);
    if (response.ok && String(url).endsWith("/api/usage/summary"))
      nodes = await response.clone().json().then((summary: UsageSummarySnapshot | null) => summary?.nodes, () => undefined);
    return response;
  }, central);
  // A computer whose provider errored, or was never read (null), hasn't answered yet.
  const answered = (backend: Backend) =>
    !!nodes?.every(({ providers }) => providers[backend] !== null && providers[backend]?.status !== "error");
  const complete: Record<Backend, boolean> = {
    claude: !list.failed && answered("claude"),
    codex: answered("codex"),
    antigravity: answered("antigravity"),
  };
  return { ...list, complete };
}

export function BackendRules({
  rules,
  change: onChange,
  request,
  fresh,
  explain,
  codexError, codexErrorKey,
}: {
  rules: Rule[];
  change: (next: Rule[]) => void;
  request: typeof fetch;
  fresh: boolean;
  explain?: () => void;
  codexError: string;
  codexErrorKey?: string;
}) {
  const { t } = useTranslation();
  const label = (id: string) => t("admin.backendRules." + id);
  const [attempt, retry] = useState(0);
  const [list, setList] = useState<Awaited<ReturnType<typeof loadAccounts>>>();
  const [expanded, setExpanded] = useState<string>();
  const central = label("central");
  // Local edits replace the array. A new array from the server starts a new editing baseline.
  const saved = useRef(rules);
  const draft = useRef<Rule[] | undefined>(undefined);
  useLayoutEffect(() => {
    if (rules !== draft.current) saved.current = rules;
  }, [rules]);
  function change(next: Rule[]) {
    draft.current = next;
    onChange(next);
  }
  const panel = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const nearby = useRef<Element[]>([]);
  /** Before a change that can unmount the focused control, remember where focus may go, nearest first. */
  function holdFocus(row?: Element | null) {
    if (!row) return;
    const places = [row, row.nextElementSibling, row.previousElementSibling, row.closest("section")];
    nearby.current = places.filter((place) => place !== null && place.matches(rowSelector)) as Element[];
  }
  function restoreFocus() {
    for (const place of nearby.current) {
      const button = place.isConnected && place.querySelector<HTMLElement>(liveButton);
      if (button) return button.focus();
    }
    heading.current?.focus();
  }
  useLayoutEffect(() => {
    if (nearby.current.length && !panel.current?.contains(document.activeElement)) restoreFocus();
    nearby.current = [];
  });
  useEffect(() => {
    let current = true;
    loadAccounts(request, central).then((value) => {
      if (!current) return;
      const focused = document.activeElement;
      if (panel.current?.contains(focused)) holdFocus(focused?.closest(rowSelector));
      setList(value);
    });
    return () => {
      current = false;
    };
  }, [request, attempt, central]);
  const rows = new Map(list?.rows);
  for (const rule of rules) {
    if (rule.kind === "backend_account" && !rows.has(key(rule))) {
      const { backendId, accountKey, accountLabel } = rule;
      rows.set(key(rule), {
        target: { kind: "backend_account", backendId, accountKey, accountLabel },
        locations: new Set(),
      });
    }
  }
  const disconnected = (target: Target) =>
    target.kind === "backend_account" && !!list?.complete[target.backendId] && !list.rows.has(key(target));
  const root = { kind: "backend_root" } as const;
  function action(target: Target, level: Level) {
    const matches = (entry: Rule) => key(entry) === key(target) && entry.level === level;
    const entry = rules.find(matches);
    const own = entry?.effect;
    const inactive = entry?.updateIdentity ? undefined : entry?.identityState;
    const parent =
      target.kind === "backend_account"
        ? rules.find((r) => r.kind === "backend" && r.backendId === target.backendId && r.level === level)?.effect
        : undefined;
    const inherited =
      target.kind !== "backend_root" &&
      (parent === "allow" || rules.some((r) => r.kind === "backend_root" && r.level === level));
    const locked = parent === "deny";
    const denied = locked || own === "deny";
    const allowed = !denied && (inherited || own === "allow");
    const unavailable =
      target.kind === "backend_account" && disconnected(target);
    function set(effect?: "allow" | "deny") {
      const row = [...(panel.current?.querySelectorAll<HTMLElement>(rowSelector) ?? [])].find(
        (item) => item.dataset.ruleRow === key(target),
      );
      holdFocus(row);
      const rest = rules.filter((r) => !matches(r));
      const refresh = effect === "allow" && target.kind === "backend_account" && target.backendId === "codex" &&
        saved.current.some(r => matches(r) && r.effect === "allow" &&
          (r.identityState === "different" || r.identityState === "unknown"));
      change(effect ? [...rest, { ...target, level, effect, ...(refresh && { updateIdentity: true }) }] : rest);
    }
    const caption = label(level === "use" ? "denyUse" : "denyManage");
    const check = (
      <label className="flex flex-wrap items-center gap-2">
        <Checkbox
          checked={allowed}
          disabled={denied || inherited || unavailable}
          onCheckedChange={(checked) => set(checked ? "allow" : undefined)}
        />
        {label(level === "use" && target.kind !== "backend_account" ? "useAll" : level)}
        {inherited && !denied && <span className="text-muted-foreground">{label("included")}</span>}
      </label>
    );
    const badge = inactive === "different" || inactive === "unknown" ? (
      <div key={level} className="flex flex-wrap items-center gap-2">
        <strong>{label(level)} · {label(inactive)}</strong>
        {inactive === "different" && <Button size="sm" variant="outline" disabled={unavailable}
          onClick={(event) => {
            holdFocus(event.currentTarget.closest(rowSelector));
            change(rules.map(r => matches(r) ? { ...r, updateIdentity: true } : r));
          }}>
          {label("updateIdentity")}
        </Button>}
        <Button size="sm" variant="outline" onClick={() => set()}>{label("remove")}</Button>
      </div>
    ) : own === "deny" && (
      <div key={level} className="flex flex-wrap items-center gap-2 text-accent-red">
        <strong>{caption}</strong>
        <span>{label("override")}</span>
        <Button
          size="sm"
          variant="outline"
          disabled={locked}
          aria-label={label("remove") + " " + caption}
          onClick={() => set()}
        >
          {label("remove")}
        </Button>
      </div>
    );
    const result =
      locked && target.kind === "backend_account"
        ? t("admin.backendRules.locked", { name: backends[target.backendId] })
        : label(denied ? "deny" : allowed ? "allow" : "none");
    return { own, check, badge, result, locked, caption, set, unavailable };
  }
  function block(backendId?: Backend) {
    const target: Target = backendId ? { kind: "backend", backendId } : root;
    const title = backendId ? backends[backendId] : label("all");
    const manage = action(target, "manage"),
      use = action(target, "use");
    return (
      <section key={title} data-rule-row={key(target)} aria-label={title} className="space-y-2 rounded-floor border border-border p-3">
        <div className="flex flex-wrap items-center gap-3">
          <h5 className="mr-auto font-semibold">{title}</h5>
          {manage.check}
          {use.check}
          {backendId && [use, manage].some((a) => a.own !== "deny") && (
            <Menu>
              <MenuTrigger render={<Button size="sm" variant="outline" />}>{label("deny")} ▾</MenuTrigger>
              <MenuPopup>
                {[use, manage].map(
                  (a) =>
                    a.own !== "deny" && (
                      <MenuItem key={a.caption} onClick={() => a.set("deny")}>
                        {a.caption}
                      </MenuItem>
                    ),
                )}
              </MenuPopup>
            </Menu>
          )}
        </div>
        {use.badge}
        {manage.badge}
        {backendId === "codex" && <p className="text-muted-foreground">{label("codex")}</p>}
        {[...rows].map(([id, { target: account, locations }]) => {
          if (account.backendId !== backendId) return null;
          const use = action(account, "use"),
            manage = action(account, "manage");
          const open = expanded === id;
          const name = account.accountLabel || account.accountKey;
          const offline = disconnected(account);
          return (
            <div
              role="group"
              aria-label={name}
              key={id}
              data-rule-row={id}
              className="space-y-2 border-t border-border pt-2"
              onKeyDown={(event) => {
                if (open && event.key === "Escape") {
                  event.stopPropagation();
                  setExpanded(undefined);
                  event.currentTarget.querySelector<HTMLButtonElement>("button[aria-expanded]")?.focus();
                }
              }}
            >
              <div className="flex flex-wrap items-center gap-2">
                {use.check}
                <div
                  className="min-w-0 flex-1 basis-32 [overflow-wrap:anywhere]"
                  data-v3-selectable-content="true"
                >
                  {name}
                  <div className="text-muted-foreground">
                    {offline
                      ? label("offline")
                      : backendId === "claude"
                        ? [...locations].join(" · ")
                        : null}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {use.locked ? (
                    <span>{use.result}</span>
                  ) : use.own !== "deny" && !offline ? (
                    <Button size="sm" variant="ghost" onClick={() => use.set("deny")}>
                      {label("deny")}
                    </Button>
                  ) : null}
                  <Button
                    size="sm"
                    variant="outline"
                    aria-expanded={open}
                    onClick={() => setExpanded(open ? undefined : id)}
                  >
                    {label("rules")} {open ? "▴" : "▾"}
                  </Button>
                </div>
              </div>
              {use.badge}
              {manage.badge}
              {backendId === "codex" && codexError && (codexErrorKey ? codexErrorKey === account.accountKey : use.own || manage.own) && (
                <p role="alert" className="text-destructive-foreground">
                  {codexError}
                </p>
              )}
              {open &&
                levels.map((level) => {
                  const a = level === "use" ? use : manage;
                  return (
                    <div
                      key={level}
                      className="flex flex-wrap items-center gap-2"
                      role="group"
                      aria-label={label(level)}
                    >
                      <span className="mr-auto font-medium">{label(level)}</span>
                      {(["inherit", "allow", "deny"] as const).map((value) => (
                        <Button
                          key={value}
                          size="sm"
                          variant={(a.own ?? "inherit") === value ? "default" : "outline"}
                          aria-pressed={(a.own ?? "inherit") === value}
                          disabled={
                            a.locked ||
                            (value !== "inherit" && (offline || (value === "allow" && a.unavailable)))
                          }
                          onClick={() => a.set(value === "inherit" ? undefined : value)}
                        >
                          {label(value)}
                        </Button>
                      ))}
                      <span className="min-w-24 text-muted-foreground">→ {a.result}</span>
                    </div>
                  );
                })}
            </div>
          );
        })}
        {backendId === "antigravity" && <p className="text-muted-foreground">{label("ssh")}</p>}
      </section>
    );
  }
  return (
    <div ref={panel} className="space-y-3" data-testid="backend-rules">
      <h4 ref={heading} tabIndex={-1} className="font-semibold outline-hidden">{label("title")}</h4>
      <p className="text-muted-foreground" data-v3-selectable-content="true">
        {label("union")}
      </p>
      {fresh && <p>{label("new")}</p>}
      {!list ? (
        <FrameLoading inline label={label("loading")} />
      ) : (
        list.failed && (
          <div role="alert">
            {label("failed")}{" "}
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                heading.current?.focus();
                setList(undefined);
                retry(attempt + 1);
              }}
            >
              {t("admin.users.retry")}
            </Button>
          </div>
        )
      )}
      {block()}
      {(Object.keys(backends) as Backend[]).map(block)}
      <p>{label("sandbox")}</p>
      {explain && (
        <Button variant="link" className="h-auto max-w-full whitespace-normal text-left" onClick={explain}>
          {label("explain")}
        </Button>
      )}
    </div>
  );
}
