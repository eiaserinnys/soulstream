import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Checkbox, Input } from "@seosoyoung/soul-ui";

type Status = {
  legacyServiceAccess: boolean;
  membersAvailable?: boolean;
  invitations: { id: string; email: string; members?: boolean }[];
};
const path = "/api/admin/invitations";

export function Invitations({
  request,
  refresh = 0,
  active = true,
  membersName = "Members",
}: {
  request: typeof fetch;
  refresh?: number;
  active?: boolean;
  membersName?: string;
}) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<Status>();
  const [link, setLink] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [members, setMembers] = useState(false);
  const [revision, reload] = useState(0);
  const [readFailed, setReadFailed] = useState(false);
  useEffect(() => {
    let current = true;
    setMembers(false);
    setStatus(undefined);
    setReadFailed(false);
    void request(path)
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (current) setStatus(data);
      })
      .catch(() => {
        if (current) setReadFailed(true);
      });
    return () => {
      current = false;
    };
  }, [request, refresh, revision]);
  useEffect(() => {
    if (!active) setMembers(false);
  }, [active]);
  const available = active && status?.membersAvailable === true;
  async function change(id?: string) {
    setBusy(true);
    setError("");
    setLink("");
    try {
      const response = await request(
        id ? path + "/" + id : path,
        id
          ? { method: "DELETE" }
          : {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(
                available && members ? { email, members: true } : { email },
              ),
            },
      );
      const data = await response.json();
      if (!response.ok) {
        if (
          data.code === "MEMBERS_UNAVAILABLE" ||
          data.detail === "MEMBERS_UNAVAILABLE"
        ) {
          setError(t("admin.users.membersUnavailable"));
          reload((value) => value + 1);
          return;
        }
        setError(
          data.detail === "LEGACY_SERVICE_ACCESS_ENABLED"
            ? t("admin.users.legacy")
            : data.detail === "EXTERNAL_LOGIN_REQUIRED"
              ? t("admin.users.external")
              : data.code === "PASSWORD_LOGIN_ENABLED"
                ? t("admin.users.passwordOff")
                : data.detail === "EMAIL_IN_USE"
                  ? t("admin.users.inUse")
                  : t("admin.users.saveError"),
        );
        return;
      }
      if (!id) {
        setLink(window.location.origin + "/#invitation=" + data.token);
        setEmail("");
      }
      reload((value) => value + 1);
    } catch {
      setError(t("admin.users.saveError"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="space-y-2 text-sm">
      {status?.legacyServiceAccess && (
        <p role="status" className="rounded-floor border border-border p-3">
          {t("admin.users.legacy")}
        </p>
      )}
      {readFailed && (
        <div role="alert" className="flex flex-wrap items-center gap-2">
          {t("admin.users.loadError")}
          <Button
            size="sm"
            variant="outline"
            onClick={() => reload((value) => value + 1)}
          >
            {t("admin.users.retry")}
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="text-destructive-foreground">
          {error}
        </p>
      )}
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void change();
        }}
      >
        <Input
          className="min-w-0 basis-48 grow"
          type="email"
          required
          value={email}
          aria-label={t("admin.users.email")}
          placeholder={t("admin.users.email")}
          onChange={(event) => setEmail(event.target.value)}
        />
        {available && (
          <div className="min-w-0 basis-full space-y-1">
            <label className="flex items-center gap-2">
              <Checkbox
                checked={members}
                disabled={busy}
                onCheckedChange={(value) => setMembers(value === true)}
              />
              <span className="[overflow-wrap:anywhere]">{membersName}</span>
            </label>
            <p className="text-muted-foreground">
              {t("admin.users.membersHelp")}
            </p>
          </div>
        )}
        <Button
          size="sm"
          type="submit"
          disabled={busy || status?.legacyServiceAccess}
        >
          {t("admin.users.invite")}
        </Button>
      </form>
      {link && (
        <label className="block space-y-1">
          {t("admin.users.link")}
          <Input
            value={link}
            readOnly
            onFocus={(event) => event.target.select()}
          />
        </label>
      )}
      {status?.invitations?.map((item) => (
        <div
          key={item.id}
          className="flex flex-wrap items-center justify-between gap-2"
        >
          <span className="min-w-0 basis-48 grow [overflow-wrap:anywhere]">
            {item.email}
            {item.members === true && <strong> · {membersName}</strong>}
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void change(item.id)}
          >
            {t("admin.users.revoke")}
          </Button>
        </div>
      ))}
    </section>
  );
}
