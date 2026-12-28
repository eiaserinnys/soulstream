export function isCardWaitingForSignIn(card: {
  status: string;
  blockedKind: string | null;
  now?: { system?: { code: string } | null } | null;
}): boolean {
  return card.status === "blocked" && card.blockedKind === "no_report" && card.now?.system?.code === "authWait";
}
