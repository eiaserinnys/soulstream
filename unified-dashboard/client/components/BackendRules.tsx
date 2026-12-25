import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Checkbox, FrameLoading } from "@seosoyoung/soul-ui";
import { Menu, MenuTrigger, MenuPopup, MenuItem } from "../../../packages/soul-ui/src/components/ui/menu";
import { backends, inventory, key, type Backend, type Level, type Rule, type Target } from "./backend-rules";

const levels = ["use", "manage"] as const;
export function BackendRules({
  rules,
  change,
  request,
  fresh,
  explain,
  codexError,
}: {
  rules: Rule[];
  change: (next: Rule[]) => void;
  request: typeof fetch;
  fresh: boolean;
  explain?: () => void;
  codexError: string;
}) {
  const { t } = useTranslation();
  const label = (id: string) => t("admin.backendRules." + id);
  const [attempt, retry] = useState(0);
  const [list, setList] = useState<Awaited<ReturnType<typeof inventory>>>();
  const [expanded, setExpanded] = useState<string>();
  const central = label("central");
  useEffect(() => {
    let current = true;
    inventory(request, central).then((value) => {
      if (current) setList(value);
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
  const root = { kind: "backend_root" } as const;
  function action(target: Target, level: Level) {
    const matches = (entry: Rule) => key(entry) === key(target) && entry.level === level;
    const own = rules.find(matches)?.effect;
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
      target.kind === "backend_account" && (target.backendId === "codex" || !list?.rows.has(key(target)));
    function set(effect?: "allow" | "deny") {
      const rest = rules.filter((r) => !matches(r));
      change(effect ? [...rest, { ...target, level, effect }] : rest);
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
    const badge = own === "deny" && (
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
      <section key={title} aria-label={title} className="space-y-2 rounded-floor border border-border p-3">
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
        {[...rows].map(([id, { target: account, locations }]) => {
          if (account.backendId !== backendId) return null;
          const use = action(account, "use"),
            manage = action(account, "manage");
          const open = expanded === id;
          const name = account.accountLabel || account.accountKey;
          return (
            <div
              role="group"
              aria-label={name}
              key={id}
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
                    {!locations.size
                      ? label("offline")
                      : backendId === "claude"
                        ? [...locations].join(" · ")
                        : null}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {use.locked ? (
                    <span>{use.result}</span>
                  ) : use.own !== "deny" && locations.size > 0 ? (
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
              {backendId === "codex" && <p className="text-muted-foreground">{label("codex")}</p>}
              {backendId === "codex" && codexError && (use.own || manage.own) && (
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
                            (value !== "inherit" && (!locations.size || (value === "allow" && a.unavailable)))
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
    <div className="space-y-3" data-testid="backend-rules">
      <h4 className="font-semibold">{label("title")}</h4>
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
