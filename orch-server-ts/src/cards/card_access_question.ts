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
  const service = provider ?? target.modelPreset?.split("@")[0];
  const prefix = service ? service + " " : "";
  switch (language) {
    case "ko": return `카드가 시작되지 않았습니다. ${profile ? `에이전트 ‘${agent}’ 사용이 거부되었습니다.` : `컴퓨터 ‘${node}’에서 ${prefix}계정 사용이 거부되었습니다.`} 카드를 시작한 사람이나 에이전트 또는 그 에이전트가 대신 일하는 사람에게 이 사용 권한이 없습니다. 관리자에게 권한을 받은 후 ‘했어’를 눌러 다시 시도하거나, 권한이 있는 사람이 카드 상태를 ‘실행 중’으로 바꿔 직접 시작하세요.`;
    case "ja": return `カードは開始されていません。${profile ? `エージェント「${agent}」の使用` : `コンピューター「${node}」での ${prefix}アカウントの使用`}が拒否されました。開始した人かエージェント、またはその依頼者に使用権限がありません。管理者から権限を取得して「対応しました」を押して再試行するか、権限のある人がカードの状態を「実行中」に変更して直接開始してください。`;
    case "zh-Hans": return `卡片尚未启动。${profile ? `使用智能体“${agent}”` : `在计算机“${node}”上使用 ${prefix}账户`}的请求被拒绝。启动卡片的人、智能体或其所代表的人缺少使用权限。请向管理员申请权限后点击“我已处理”重试，或让有权限的人将卡片状态改为“执行中”来直接启动卡片。`;
    default: return `The card hasn't started. ${profile ? `Use of agent “${agent}”` : `Use of ${service ? `a ${service} account` : "an account"} on computer “${node}”`} was refused. The person or agent who started the card, or someone that agent works for, lacks permission to use it. Get access from an Admin and select “I did it” to retry, or ask someone with access to start the card by changing its status to “Running”.`;
  }
}
