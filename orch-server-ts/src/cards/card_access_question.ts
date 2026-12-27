import type { CardTarget } from "./card_dispatcher.js";

export function accessRefusal(error: unknown) {
  const code = (error as {code?: unknown} | null)?.code;
  if (code === "PROFILE_USE_DENIED") return "profile";
  if (code === "BACKEND_ACCOUNT_USE_DENIED") return "account";
}

export type AccessContext = { language?: "en" | "ko" | "ja" | "zh-Hans"; provider?: string };

export function accessQuestion(reason: NonNullable<ReturnType<typeof accessRefusal>>, target: CardTarget,
  {language, provider}: AccessContext = {}) {
  const profile = reason === "profile";
  const agent = target.agentId.split("@")[0];
  const node = target.nodeId.split("@")[0];
  const service = provider ?? target.modelPreset?.split("@")[0] ?? "";
  switch (language) {
    case "ko": return `카드가 시작되지 않았습니다. ${profile ? `에이전트 ‘${agent}’ 사용이 거부되었습니다.` : `컴퓨터 ‘${node}’에서 ${service} 계정 사용이 거부되었습니다.`} 카드를 시작한 사람이나 에이전트 또는 그 에이전트가 대신 일하는 사람에게 이 사용 권한이 없습니다. 관리자에게 권한을 받은 후 완료를 눌러 다시 시도하거나, 권한이 있는 사람이 카드 실행 설정에서 직접 시작하세요.`;
    case "ja": return `カードは開始されていません。${profile ? `エージェント「${agent}」の使用` : `コンピューター「${node}」での ${service} アカウントの使用`}が拒否されました。開始した人かエージェント、またはその依頼者に使用権限がありません。管理者から権限を取得して完了を押すか、権限のある人がカードの実行設定から直接開始してください。`;
    case "zh-Hans": return `卡片尚未启动。${profile ? `使用智能体“${agent}”` : `在计算机“${node}”上使用 ${service} 账户`}的请求被拒绝。启动卡片的人、智能体或其所代表的人缺少使用权限。请向管理员申请权限后确认重试，或让有权限的人从卡片的运行设置中自行启动。`;
    default: return `The card hasn't started. ${profile ? `Use of agent “${agent}”` : `Use of a ${service} account on computer “${node}”`} was refused. The person or agent who started the card, or someone that agent works for, lacks permission to use it. Get access from an Admin and confirm to retry, or have someone with access start the card themselves from its run settings.`;
  }
}
