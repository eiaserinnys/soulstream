import { NotificationsSettingsTab } from "./config/NotificationsSettingsTab";
import { AgentTeamsTab } from "./AgentTeamsTab";
import { AtomSettingsTab } from "./config/AtomSettingsTab";
import { AuditEntriesTab } from "./AuditEntriesTab";
import { InstallationSettingsTab } from "./installation/InstallationSettingsTab";
import { RuntimeConfigSettingsTab } from "./runtime-config/RuntimeConfigSettingsTab";
import "./config/config-layout.css";
import "../v3/v3-card-board.css";
import { DEFAULT_WALLPAPER_PHOTO_URL, WALLPAPER_PRESETS, fileToWallpaperDataUrl, type WallpaperSettings } from "@seosoyoung/soul-ui/lib/wallpaper-settings";
import { ArrowLeft, Check } from "lucide-react";
import { FileStorageTab } from "./FileStorageTab";
import { CardDispatchTab } from "./CardDispatchTab";
import { PersistentDefaultsSettingsForm } from "./PersistentDefaultsSettingsForm";
import { SummarySettingsForm } from "./SummarySettingsForm";
import { ModelCatalogSettingsTab } from "./model-catalog/ModelCatalogSettingsTab";
import { NodePlacementSettingsTab } from "./node-placement/NodePlacementSettingsTab";
/**
 * ConfigModal - 설정 모달 (unified-dashboard)
 *
 * 모달 쉘 + 탭 선택 상태 + 하위 컴포넌트 조합만 담당한다.
 *   - 필드 렌더링  : components/config/SettingFieldWidget
 *   - 카테고리 탭  : components/config/ConfigCategoryNav
 *   - 결과 메시지  : components/config/ConfigResultMessage
 *   - API / 상태  : hooks/useConfigSettings
 *
 * V3 설정 탭과 운영 패널을 조합한다.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogPanel,
  Button,
  FrameLoading,
  DEFAULT_LIQUID_GLASS_SETTINGS,
  useAuth,
  useAppearancePreference,
  useDashboardStore,
} from "@seosoyoung/soul-ui";
import { NodePanel } from "./NodePanel";
import { V3_CARD_GAP_PX } from "../v3/v3-layout-metrics";
import { useIsIndexDesign } from "../v3/v3-dashboard-styles";
import { ContradictionsTab } from "./ContradictionsTab";
import { AgentOwnersTab } from "./AgentOwnersTab";
import { LibrarianTab } from "./LibrarianTab";
import { PagePlacementTab } from "./PagePlacementTab";
import { UserManagementTab } from "./UserManagementTab";
import { AccessExplainTab } from "./AccessExplainTab";
import { LoginSettingsTab } from "./LoginSettingsTab";
import { OwnedAgentsTab } from "./OwnedAgentsTab";
import { ConnectedAppsTab } from "./config/ConnectedAppsTab";
import { AccessLinksTab } from "./AccessLinksTab";
import { WebhooksTab } from "./WebhooksTab";
import { McpSettingsTab } from "./mcp/McpSettingsTab";
import { AgentProfileEditorTab } from "./AgentProfileEditorTab";
import { ContextBundleSettingsTab } from "./ContextBundleSettingsTab";
import { SkillCatalogTab } from "./guides/SkillCatalogTab";
import { resetGuideSession } from "../lib/skill-guides";
import { SettingFieldWidget } from "./config/SettingFieldWidget";
import { APPEARANCES } from "@seosoyoung/soul-ui/lib/user-preferences-envelope";
import { CatalogSelectionField } from "./CatalogSelectionField";
import { ConfigCategoryNav } from "./config/ConfigCategoryNav";
import { DEFAULT_CONFIG_TAB_ID, visibleConfigTabs } from "./config/configTabs";
import { ConfigResultMessage } from "./config/ConfigResultMessage";
import { ConfigModalFooter } from "./config/ConfigModalFooter";
import { SettingsDraftContext, useSettingsDraftHost } from "./config/settings-draft";
import { useConfigSettings } from "../hooks/useConfigSettings";
import {
  readPersistentSessionDevicePreferences,
  setPersistentSessionStartScreen,
  type PersistentSessionDevicePreferences,
  type PersistentSessionStartScreen,
} from "../lib/persistent-session-device-preferences";
import { LiquidGlassTab } from "./LiquidGlassTab";
import { ChatTypographyTab } from "./ChatTypographyTab";
import { LanguageSettings } from "./LanguageSettings";
import { SessionReviewPolicyTab } from "./SessionReviewPolicyTab";
import { UsageLogTab } from "./UsageLogTab";
import { RecurringJobsTab } from "./RecurringJobsTab";
import { AutomationWorkspace } from "./automation/AutomationWorkspace";
import { PersistentSessionsTab } from "./PersistentSessionsTab";
import { CodingAgentsTab } from "./CodingAgentsTab";
import { GitReposTab } from "./GitReposTab";
import { UsageStatsTab } from "./usage-stats/UsageStatsTab";
import { registerDashboardReader, updateDashboardReaderPlacement } from "../pwa/dashboard-reload";

export interface ConfigModalApi {
  request: typeof fetch;
  recurring: typeof import("./RecurringJobsTab").recurringJobsApi;
  cards: typeof import("@seosoyoung/soul-ui/cards/card-api").cardRequest;
  nodes: ReturnType<typeof import("../store/orchestrator-store").useOrchestratorStore.getState>["nodes"];
  assignment: import("../v3/AgentNodeAssignmentFields").AssignmentData;
}
interface ConfigModalProps {
  initialTab?: string;
  /** persistent 탭을 열 때 처음 골라 둘 영구 세션. */
  initialPersistentSessionId?: string | null;
  /** 설정창에서 영구 세션을 저장한 뒤 저장값을 받는다(PAS 창이 새로 읽지 않고 반영한다). */
  onPersistentSessionSaved?(session: import("../lib/persistent-sessions").PersistentSession): void;
  userEditor?: "edit";
  api?: ConfigModalApi;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ConfigModal({ open, onOpenChange, api, initialTab, userEditor, initialPersistentSessionId, onPersistentSessionSaved }: ConfigModalProps) {
  const { t } = useTranslation();
  const [appearance, setAppearance] = useAppearancePreference();
  const { user, refreshAuthStatus } = useAuth();
  const isAdmin = Boolean(api || user?.isAdmin);
  const popupRef = useRef<HTMLDivElement>(null);
  const setPopupRef = useCallback((popup: HTMLDivElement | null) => {
    popupRef.current = popup;
    updateDashboardReaderPlacement();
  }, []);
  useEffect(() => open ? registerDashboardReader(() => ({ popup: popupRef.current })) : undefined, [open]);

  const {
    categories,
    formData,
    loading,
    saving,
    error,
    result,
    changedKeys,
    hasChanges,
    updateField,
    save,
  } = useConfigSettings(open && isAdmin, api?.request);

  const [localChat, setLocalChat] = useState<import("@seosoyoung/soul-ui").ChatFontSize>(14);
  const [localGlass, setLocalGlass] = useState(DEFAULT_LIQUID_GLASS_SETTINGS);
  const [selectedTab, setSelectedTab] = useState<string>(initialTab ?? DEFAULT_CONFIG_TAB_ID);
  const [mcpProfileTarget, setMcpProfileTarget] = useState<string | undefined>();
  const [agentMcpTarget, setAgentMcpTarget] = useState<{ agentId: string; nodeId: string } | undefined>();
  const userEmail = typeof user?.email === "string" ? user.email : null;
  const [pasDevicePreferences, setPasDevicePreferences] = useState<PersistentSessionDevicePreferences>(() => userEmail
    ? readPersistentSessionDevicePreferences(userEmail)
    : { startScreen: "pas", lastSessionId: null, showWeeklyUsage: false, weeklyUsageNodeSelection: null });
  const [mobileIndex, setMobileIndex] = useState(() => !initialTab && narrowSettingsViewport());
  const indexDesign = useIsIndexDesign();
  const narrowViewport = useNarrowSettingsViewport();
  const detailHidden = mobileIndex && narrowViewport;
  const [discardPrompt, setDiscardPrompt] = useState(false);
  const saveInFlight = useRef(false);
  const draftHost = useSettingsDraftHost();
  const saveChanges = async () => {
    if (saveInFlight.current) return;
    saveInFlight.current = true;
    try { await save(); } finally { saveInFlight.current = false; }
  };
  const canManage = user?.canManageAccounts === true;
  const [keepConnections, setKeepConnections] = useState(false);
  useEffect(() => {
    if (!open || selectedTab !== "coding_agents") setKeepConnections(false);
    else if (canManage || isAdmin) setKeepConnections(true);
  }, [open, selectedTab, canManage, isAdmin]);
  const showConnections = canManage || (open && keepConnections && selectedTab === "coding_agents");
  const [enabled, setEnabled] = useState(false);
  const initialSwitchRead = useRef<AbortController | null>(null);
  const switchSaved = (value: boolean) => {
    initialSwitchRead.current?.abort();
    setEnabled(value);
  };
  useEffect(() => {
    setEnabled(false);
    if (!open || !isAdmin) return;
    const controller = new AbortController();
    initialSwitchRead.current = controller;
    const { signal } = controller;
    void (async () => {
      try {
        const response = await (api?.request ?? fetch)("/api/admin/multi-user", { signal });
        if (response.ok && (await response.json()).enabled === true && !signal.aborted) setEnabled(true);
      } catch { /* Keep the tab hidden until confirmed. */ }
    })();
    return () => controller.abort();
  }, [open, isAdmin, api?.request]);
  const tabs = useMemo(() => visibleConfigTabs(isAdmin, t, showConnections, user?.settingsPages, enabled), [enabled, isAdmin, t, showConnections, user?.settingsPages]);

  useEffect(() => {
    if (!selectedTab) {
      const firstTab = initialTab ?? DEFAULT_CONFIG_TAB_ID;
      if (firstTab) setSelectedTab(firstTab);
    }
  }, [categories, tabs, selectedTab]);
  useEffect(() => {
    if (!open) { setSelectedTab(initialTab ?? DEFAULT_CONFIG_TAB_ID); setMobileIndex(!initialTab && narrowSettingsViewport()); setDiscardPrompt(false); draftHost.reset(); resetGuideSession(); }
  }, [open]);
  useEffect(() => {
    if (open && userEmail) setPasDevicePreferences(readPersistentSessionDevicePreferences(userEmail));
  }, [open, userEmail]);

  const activeCategory = categories.find((c) => c.name === selectedTab);
  const selectedDefinition = tabs.find(tab => tab.id === selectedTab);
  const isUsageStatsTab = selectedTab === "usage_stats";
  const hasTabs = categories.length > 0 || tabs.length > 0;

  const activeLabel = selectedDefinition?.label ?? activeCategory?.label ?? t("settings.title");
  const close = () => {
    if (saving || saveInFlight.current || draftHost.draft?.busy) return;
    if (!hasChanges && !draftHost.draft?.changeCount) { onOpenChange(false); return; }
    draftHost.reset();
    setDiscardPrompt(true);
  };
  const openTab = (name: string, apply: () => void) => {
    const label = tabs.find(tab => tab.id === name)?.label ?? categories.find(category => category.name === name)?.label ?? name;
    const move = () => { apply(); setSelectedTab(name); setMobileIndex(false); };
    if (name === selectedTab) move(); else draftHost.channel.leave(label, move);
  };
  return (
    <Dialog open={open} onOpenChange={next => { if (next) return; if (draftHost.pending) draftHost.stay(); else close(); }}>
      <DialogPopup ref={setPopupRef} className="approved-dialog config-dialog max-w-5xl" closeProps={{ disabled: saving, onClick: event => { event.preventDefault(); close(); } }} style={{ "--v3-card-gap": `${V3_CARD_GAP_PX}px` } as CSSProperties}>
        <DialogHeader>
          <DialogTitle>{t("settings.title")}</DialogTitle>
        </DialogHeader>

        <SettingsDraftContext.Provider value={draftHost.channel}>
        <DialogPanel className="config-dialog-panel" scrollable={false} scrollFade={false}>
          {loading && <FrameLoading label={t("settings.loading")} />}
          {error && !loading && (
            <div className="text-destructive-foreground text-sm py-4 text-center" data-v3-selectable-content="true">
              ❌ {error}
            </div>
          )}
          {!loading && hasTabs && (
            <div className="config-layout" data-mobile-index={mobileIndex}>
              <ConfigCategoryNav
                categories={categories}
                tabs={tabs}
                activeCategory={selectedTab}
                onSelect={name => openTab(name, () => { setMcpProfileTarget(undefined); setAgentMcpTarget(undefined); })}
              />
              <section className="config-detail" aria-label={activeLabel}>
              <button type="button" className="config-back" onClick={() => setMobileIndex(true)}><ArrowLeft className="size-4" aria-hidden="true"/>{t("settings.allSettings")}</button>
              <header className="config-detail-heading"><h2>{activeLabel}</h2><p>{selectedDefinition?.description ?? t("settings.defaultCategoryDescription")}</p></header>
              {selectedDefinition?.id === "appearance" ? (detailHidden ? null : <div className="config-appearance">
                <section className="space-y-4 rounded-floor border border-[var(--lg-line)] bg-muted/20 px-4 py-4">
                  <CatalogSelectionField
                    label={t("settings.theme.label")}
                    ariaLabel={t("settings.theme.label")}
                    labelClassName="block text-sm font-semibold text-foreground"
                    value={appearance}
                    selectedLabel={t(`settings.theme.${appearance}`)}
                    options={APPEARANCES.filter(value => !indexDesign || value !== "light" || appearance === "light").map(value => ({ value, label: t(`settings.theme.${value}`) }))}
                    onValueChange={(value) => {
                      const selected = APPEARANCES.find(option => option === value);
                      if (selected) setAppearance(selected);
                    }}
                  />
                </section>
                <WallpaperPicker local={Boolean(api)} />
                <LanguageSettings />
                <ChatTypographyTab preference={api ? {value:localChat,set:setLocalChat} : undefined}/>
                {userEmail ? <section className="space-y-4 rounded-floor border border-[var(--lg-line)] bg-muted/20 px-4 py-4">
                  <CatalogSelectionField
                    label={t("settings.startScreen")}
                    ariaLabel={t("settings.startScreen")}
                    labelClassName="block text-sm font-semibold text-foreground"
                    value={pasDevicePreferences.startScreen}
                    selectedLabel={t(startScreenLabelKey(pasDevicePreferences.startScreen))}
                    options={(["board", "pas", "constellation"] as const).map(value => ({ value, label: t(startScreenLabelKey(value)) }))}
                    onValueChange={(value) => {
                      if (value !== "board" && value !== "pas" && value !== "constellation") return;
                      setPasDevicePreferences(setPersistentSessionStartScreen(userEmail, value));
                    }}
                  />
                </section> : null}
                {indexDesign ? null : <details className="config-advanced"><summary>{t("settings.glassDetails")}<span>{t("settings.advanced")}</span></summary><LiquidGlassTab preference={api ? {value:localGlass,set:patch=>setLocalGlass(value=>({...value,...patch}))} : undefined}/></details>}
              </div>) : selectedDefinition?.id === "nodes" ? (
                // 구역 틀 테두리는 두지 않는다. 노드 카드와 사용량 행이 이미 테두리를 가진다.
                <div>
                  <NodePanel
                    access={{ admin: isAdmin, email: userEmail ?? "", backends: user?.manageableBackends ?? [], canManage }}
                    request={api?.request}
                    sampleNodes={api?.nodes}
                  />
                </div>
              ) : selectedDefinition?.id === "recurring_jobs" ? (
                <RecurringJobsTab api={api?.recurring} assignment={api?.assignment} />
              ) : selectedDefinition?.id === "automation" ? (
                open && !mobileIndex ? <AutomationWorkspace mode="global" request={api?.request} /> : null
              ) : selectedDefinition?.id === "agent_teams" ? (
                <AgentTeamsTab isAdmin={isAdmin} request={api?.request} />
              ) : selectedDefinition?.id === "persistent" ? (
                <PersistentSessionsTab isAdmin={isAdmin} request={api?.request} assignment={api?.assignment} initialPersistentSessionId={initialPersistentSessionId} onSessionSaved={onPersistentSessionSaved} />
              ) : selectedDefinition?.id === "my_activity" || selectedDefinition?.id === "audit_log" ? (
                open && !mobileIndex ? <AuditEntriesTab key={selectedDefinition.id} own={selectedDefinition.id === "my_activity"} request={api?.request} /> : null
              ) : selectedDefinition?.id === "usage_log" ? (
                <UsageLogTab request={api?.request} />
              ) : selectedDefinition?.id === "usage_stats" ? (
                <UsageStatsTab request={api?.request} />
              ) : selectedDefinition?.id === "session_review" ? (
                <SessionReviewPolicyTab readOnly={!isAdmin} request={api?.request} />
              ) : selectedDefinition?.id === "file_storage" ? (
                <FileStorageTab request={api?.request} />
              ) : selectedDefinition?.id === "installation" ? (
                <InstallationSettingsTab request={api?.request} />
              ) : selectedDefinition?.id === "runtime_config" ? (
                <RuntimeConfigSettingsTab request={api?.request} />
              ) : selectedDefinition?.id === "card_dispatch" ? (
                <CardDispatchTab readOnly={!isAdmin} api={api?.cards} />
              ) : selectedDefinition?.id === "coding_agents" ? (
                <CodingAgentsTab request={api?.request} sampleNodes={api?.nodes} />
              ) : selectedDefinition?.id === "git_repos" ? (
                <GitReposTab request={api?.request} sampleNodes={api?.nodes} />
              ) : selectedDefinition?.id === "persistent_defaults" ? (
                <PersistentDefaultsSettingsForm />
              ) : selectedDefinition?.id === "summaries" ? (
                <SummarySettingsForm readOnly={!isAdmin} />
              ) : selectedDefinition?.id === "model_catalog" ? (
                <ModelCatalogSettingsTab request={api?.request} />
              ) : selectedDefinition?.id === "node_placement" ? (
                <NodePlacementSettingsTab readOnly={!isAdmin} request={api?.request} />
              ) : selectedDefinition?.id === "mcp" ? (
                open && !mobileIndex ? <McpSettingsTab request={api?.request} initialProfileId={mcpProfileTarget} onOpenAgent={(agentId, nodeId) => { setAgentMcpTarget({ agentId, nodeId }); setSelectedTab("agents"); setMobileIndex(false); }} /> : null
              ) : selectedDefinition?.id === "agents" ? (
                <AgentProfileEditorTab request={api?.request} initialMcpTarget={agentMcpTarget} onEditMcpProfile={profileId => openTab("mcp", () => setMcpProfileTarget(profileId))} onOpenBundles={() => openTab("context_bundles", () => {})} />
              ) : selectedDefinition?.id === "context_bundles" ? (
                <ContextBundleSettingsTab request={api?.request} />
              ) : selectedDefinition?.id === "atom" ? (
                open && !mobileIndex ? <AtomSettingsTab request={api?.request} /> : null
              ) : selectedDefinition?.id === "skills" ? (
                open && !mobileIndex ? <SkillCatalogTab request={api?.request} /> : null
              ) : selectedDefinition?.id === "owned_agents" ? (
                open && !mobileIndex ? <OwnedAgentsTab request={api?.request} /> : null
              ) : selectedDefinition?.id === "connected_apps" ? (
                open && !mobileIndex ? <ConnectedAppsTab request={api?.request} /> : null
              ) : selectedDefinition?.id === "access_links" ? (
                open && !mobileIndex ? <AccessLinksTab request={api?.request} /> : null
              ) : selectedDefinition?.id === "webhooks" ? (
                open && !mobileIndex ? <WebhooksTab request={api?.request} /> : null
              ) : selectedDefinition?.id === "contradictions" ? (
                <ContradictionsTab request={api?.request} />
              ) : selectedDefinition?.id === "librarian" ? (
                open && !mobileIndex ? <LibrarianTab request={api?.request} /> : null
              ) : selectedDefinition?.id === "page_placement" ? (
                <PagePlacementTab request={api?.request} />
              ) : selectedDefinition?.id === "agent_owners" ? (
                <AgentOwnersTab onAtom={() => openTab("atom", () => {})} request={api?.request} />
              ) : selectedDefinition?.id === "access_explain" ? (
                <AccessExplainTab request={api?.request} />
              ) : selectedDefinition?.id === "users" ? (
                <UserManagementTab active={open && !detailHidden} isAdmin={isAdmin} onMultiUserSaved={switchSaved} onHandover={() => openTab("agent_owners", () => {})} onOpenAccessExplain={() => openTab("access_explain", () => {})} request={api?.request} initialEditor={userEditor} />
              ) : selectedDefinition?.id === "notifications" ? (
                open && !detailHidden ? <NotificationsSettingsTab key={userEmail} email={userEmail} request={api?.request} /> : null
              ) : selectedDefinition?.id === "login" ? (
                <LoginSettingsTab userSlackId={user && "slackId" in user && typeof user.slackId === "string" ? user.slackId : null} request={api?.request} userEmail={userEmail ?? undefined} isAdmin={isAdmin} onEmailChanged={refreshAuthStatus} />
              ) : activeCategory ? (
                <div className="space-y-2">
                  {activeCategory.fields.map((field) => (
                    <SettingFieldWidget
                      key={field.key}
                      field={field}
                      value={formData[field.key] ?? ""}
                      onChange={(v) => updateField(field.key, v)}
                    />
                  ))}
                </div>
              ) : null}
              </section>
            </div>
          )}
        </DialogPanel>
        </SettingsDraftContext.Provider>

        <ConfigModalFooter
          host={draftHost}
          result={<ConfigResultMessage result={result}/>}
          discardPrompt={discardPrompt}
          onKeepEditing={() => setDiscardPrompt(false)}
          onDiscardAll={() => onOpenChange(false)}
          hasChanges={hasChanges}
          saving={saving}
          status={isUsageStatsTab ? null : hasChanges ? t("settings.changedCount", { count: changedKeys.length }) : selectedDefinition?.id === "appearance" || selectedDefinition?.id === "notifications" ? <><Check className="size-4" aria-hidden="true"/> {t("settings.applied")}</> : selectedDefinition ? t("settings.applyIndividually") : t("settings.restartNotice")}
          showSave={!isUsageStatsTab && (hasChanges || !selectedDefinition)}
          onClose={close}
          onSave={() => void saveChanges()}
        />
      </DialogPopup>
    </Dialog>
  );
}

function narrowSettingsViewport(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(max-width: 40rem)").matches;
}

function useNarrowSettingsViewport(): boolean {
  const [narrow, setNarrow] = useState(narrowSettingsViewport);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia("(max-width: 40rem)");
    const update = () => setNarrow(query.matches);
    query.addEventListener("change", update);
    update();
    return () => query.removeEventListener("change", update);
  }, []);
  return narrow;
}

function startScreenLabelKey(value: PersistentSessionStartScreen): string {
  return value === "board" ? "settings.startScreenBoard" : value === "constellation" ? "settings.startScreenConstellation" : "settings.startScreenPas";
}

const WALLPAPER_CHOICES: Array<{
  key: string;
  labelKey: string;
  thumbUrl?: string;
  settings: WallpaperSettings;
}> = [
  { key: "dawn-ridge", labelKey: "settings.wallpaper.dawn-ridge", thumbUrl: "/wallpapers/thumbs/dawn-ridge.webp", settings: { mode: "photo", customImage: DEFAULT_WALLPAPER_PHOTO_URL } },
  { key: "bokeh", labelKey: "settings.bokeh", settings: { mode: "bokeh" } },
  { key: "aurora", labelKey: "settings.wallpaper.aurora", thumbUrl: "/wallpapers/thumbs/aurora.webp", settings: { mode: "photo", customImage: "/wallpapers/aurora.webp" } },
  { key: "plain", labelKey: "settings.plain", settings: { mode: "plain" } },
];

function choiceSelected(wallpaper: WallpaperSettings, choice: WallpaperSettings): boolean {
  if (wallpaper.mode !== choice.mode) return false;
  if (choice.mode !== "photo") return true;
  return (wallpaper.customImage ?? DEFAULT_WALLPAPER_PHOTO_URL) === choice.customImage;
}

interface WallpaperTile {
  key: string;
  label: string;
  thumbUrl?: string;
  selected: boolean;
  apply: () => void;
}

function WallpaperPicker({ local = false }: {local?: boolean}) {
  const { t } = useTranslation();
  const storedWallpaper = useDashboardStore((s) => s.wallpaper);
  const storedUploadedUrl = useDashboardStore((s) => s.uploadedBackgroundUrl);
  const storedSetWallpaper = useDashboardStore((s) => s.setWallpaper);
  const storedSetWallpaperCustomImage = useDashboardStore((s) => s.setWallpaperCustomImage);
  const [localWallpaper, setLocalWallpaper] = useState(storedWallpaper);
  const [localUploadedUrl, setLocalUploadedUrl] = useState<string | null>(null);
  const wallpaper = local ? localWallpaper : storedWallpaper;
  const uploadedUrl = local ? localUploadedUrl : storedUploadedUrl;
  const setWallpaper = local ? setLocalWallpaper : storedSetWallpaper;
  const setWallpaperCustomImage = local ? async (file: File) => { const data = await fileToWallpaperDataUrl(file); setLocalUploadedUrl(data); setLocalWallpaper(value=>({...value,customImage:data,mode:"photo"})); } : storedSetWallpaperCustomImage;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const uploadInFlight = useRef(false);

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || uploadInFlight.current) return;
    if (!file.type.startsWith("image/")) { setError(t("settings.invalidImage")); return; }
    uploadInFlight.current = true;
    setError(null);
    setUploading(true);
    try {
      await setWallpaperCustomImage(file);
    } catch (err) {
      setError(t("settings.imageError"));
    } finally {
      uploadInFlight.current = false;
      setUploading(false);
    }
  };

  const tiles: WallpaperTile[] = [
    ...WALLPAPER_CHOICES.map((choice) => ({
      key: choice.key,
      label: t(choice.labelKey),
      thumbUrl: choice.thumbUrl,
      selected: choiceSelected(wallpaper, choice.settings),
      apply: () => setWallpaper(choice.settings),
    })),
  ];
  const legacyPreset = wallpaper.mode === "photo" && wallpaper.customImage
    ? WALLPAPER_PRESETS.find((preset) => preset.url === wallpaper.customImage && !WALLPAPER_CHOICES.some((choice) => choice.settings.customImage === preset.url))
    : undefined;
  if (legacyPreset) {
    tiles.push({
      key: legacyPreset.id,
      label: t(`settings.wallpaper.${legacyPreset.id}`),
      thumbUrl: legacyPreset.thumbUrl,
      selected: true,
      apply: () => setWallpaper({ mode: "photo", customImage: legacyPreset.url }),
    });
  }
  if (wallpaper.mode === "metal") {
    tiles.push({
      key: "metal",
      label: t("settings.metal"),
      selected: true,
      apply: () => setWallpaper({ mode: "metal" }),
    });
  }
  if (uploadedUrl) {
    tiles.push({
      key: "uploaded",
      label: t("settings.myPhoto"),
      thumbUrl: uploadedUrl,
      selected: wallpaper.mode === "photo" && wallpaper.customImage === uploadedUrl,
      apply: () => setWallpaper({ mode: "photo", customImage: uploadedUrl }),
    });
  } else if (wallpaper.mode === "photo" && wallpaper.customImage && !WALLPAPER_CHOICES.some((choice) => choice.settings.customImage === wallpaper.customImage) && !legacyPreset) {
    tiles.push({
      key: "custom",
      label: t("settings.myPhoto"),
      thumbUrl: wallpaper.customImage,
      selected: true,
      apply: () => setWallpaper({ mode: "photo", customImage: wallpaper.customImage }),
    });
  }

  return (
    <section className="config-wallpaper">
      <div className="mb-2 flex items-center justify-between gap-3">
        <div>
          <div className="mt-0.5 text-sm font-semibold text-foreground">
            {t("settings.background")}
          </div>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="rounded-full"
          disabled={uploading}
          onClick={() => { if (!uploadInFlight.current) fileInputRef.current?.click(); }}
        >
          {uploading ? t("settings.uploading") : t("settings.upload")}
        </Button>
      </div>
      <div className="config-wallpaper-options">
        {tiles.map((tile) => (
          <button
            key={tile.key}
            type="button"
            disabled={uploading}
            data-wallpaper={tile.key}
            aria-pressed={tile.selected}
            onClick={tile.apply}
          >
            <span className="wallpaper-swatch" aria-hidden="true">
              {tile.thumbUrl && <img src={tile.thumbUrl} alt="" loading="lazy" draggable={false}/>}
            </span>
            <span>{tile.label}</span>
          </button>
        ))}
      </div>
      {error && (
        <div role="alert" className="mt-2 rounded-floor bg-accent-red/10 px-3 py-2 text-sm text-destructive-foreground" data-v3-selectable-content="true">
          {error}
        </div>
      )}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(event) => void handleFileChange(event)}
      />
    </section>
  );
}
