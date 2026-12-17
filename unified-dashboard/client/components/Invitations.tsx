import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Input } from "@seosoyoung/soul-ui";

type Status = {
  legacyServiceAccess: boolean;
  invitations: { id: string; email: string }[];
};
const path = "/api/admin/invitations";

export function Invitations({ request }: { request: typeof fetch }) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<Status>();
  const [link, setLink] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function load() {
    const response = await request(path);
    if (!response.ok) throw new Error();
    setStatus(await response.json());
  }
  useEffect(() => {
    void load().catch(() => setError(t("admin.users.loadError")));
  }, [request]);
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
              body: JSON.stringify({ email }),
            },
      );
      const data = await response.json();
      if (!response.ok) {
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
      await load();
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
      {error && (
        <p role="alert" className="text-destructive-foreground">
          {error}
        </p>
      )}
      <form
        className="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void change();
        }}
      >
        <Input
          type="email"
          required
          value={email}
          aria-label={t("admin.users.email")}
          placeholder={t("admin.users.email")}
          onChange={(event) => setEmail(event.target.value)}
        />
        <Button
          size="sm"
          type="submit"
          disabled={busy || !status || status.legacyServiceAccess}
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
        <div key={item.id} className="flex items-center justify-between gap-2">
          <span className="break-all">{item.email}</span>
          <Button
            size="sm"
            variant="outline"
            disabled={busy || status.legacyServiceAccess}
            onClick={() => void change(item.id)}
          >
            {t("admin.users.revoke")}
          </Button>
        </div>
      ))}
    </section>
  );
}
