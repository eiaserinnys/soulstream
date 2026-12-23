# Soulstream 멀티유저 지원 — AI 백엔드 설정 및 계정 권한 설계 (P11 기반)

이 문서는 [멀티유저 로드맵 #2857](https://github.com/eiaserinnys/soulstream/issues/2857) 아래 [1단계 설계](multi-user-phase-1.md)(#2894)와 [2단계 에이전트 권한 설계](multi-user-agent-permissions.md)(#3008)를 잇는다. 한 팀이 공유하는 설치에서 **AI 백엔드(Claude, Codex, Antigravity) 설정 위임, 계정별 권한, 첫 로그인 설정**을 다룬다. Linux 설치 스크립트(#3046), 첫 로그인 설정 화면(#3048), Claude 계정 중단 사유(#3047)는 이미 PR이 열려 있고, 나머지 14개 부분은 구현 PR을 올리기 전 메인테이너 의견을 구하는 제안이다.

## 1. 문제와 관리자·팀원이 얻는 것

지금은 백엔드 연결이 관리자 전용이고 첫 로그인 안내 화면이 없다. 비관리자는 연결된 모든 Claude 계정을 함께 쓰며 모든 계정의 이메일과 사용량을 본다.

- **관리자**: 역할별로 **설정(Set up)**과 **사용(Use)**을 나누어 제어한다. 개인 계정의 이메일과 사용량을 미허용 팀원에게 숨긴다. 첫 설정 화면에서 계정을 연결하고 새 팀원 기본 접근을 정한다. 설정의 **접근 이유 설명(Access explain)**에서 계정별 허용·거부 이유를 확인한다.
- **팀원**: 관리자 권한 없이 위임받은 백엔드·계정만 관리한다. 본인이 쓰거나 설정할 수 있는 계정만 본다. 업그레이드해도 Claude 접근을 잃지 않는다.

## 2. 권한 모델

기존 P2 역할·그룹 모델과 `role_entries`를 확장한다.

- **독립된 두 동작**: **설정(Set up)**과 **사용(Use)**은 서로 영향을 주지 않는다. 백엔드 수준 `Set up`은 새 계정 추가·약관 동의·중앙 풀 설정을, 계정 수준 `Set up`은 기존 계정 수정·삭제·재연결을 다룬다.
- **세 계층**: `role_entries`에 `backend_root`(현재·향후 모든 백엔드와 계정), `backend`(한 백엔드의 현재·향후 모든 계정), `backend_account`(특정 Claude 계정 또는 한 컴퓨터의 Codex·Antigravity 계정)를 둔다.
- **거부 우선(Deny wins)과 관리자 예외**: 폴더·에이전트 권한과 같은 규칙을 `Use`와 `Set up`에 각각 적용한다.
  - 관리자와 내장 `Admin` 역할 에이전트 프로필은 평가를 건너뛴다(`Deny`가 관리자를 막지 않음). 비활성 사용자는 항상 거부된다.
  - 비관리자는 직접 역할과 그룹 역할을 모두 합산한다. 대상 계정 → 백엔드 → `backend_root` 중 **어느 역할·계층에라도** `Deny`가 있으면 거부된다. `Deny`가 없고 유효한 `Allow`가 있으면 허용된다.
  - **예시**: 엔지니어링 역할에 `Claude 전체 사용 허용`과 `개인 Claude 계정 사용 거부`를 두면, 팀원은 모든 공용 Claude 계정(추후 추가분 포함)을 쓰지만 개인 계정은 다른 역할에 허용이 있어도 못 쓴다. 상위 `Allow` 아래 하위 `Deny`는 유효한 예외이며 모순이 아니다. 상위·타 역할 `Deny`에 가려지는 `Allow`는 모순 검사(Contradictions)에 표시하고, `backend_root` `Deny` 저장은 확인을 거친다.
- **가시성과 보호**:
  - 비관리자는 `Use` 또는 `Set up` 권한이 있는 계정의 이메일·사용량만 본다. `Set up`만 있고 `Use`가 거부된 계정은 *"이 계정은 사용할 수 없습니다"*로 표시한다. 모델 사용 가능 여부와 한도는 `Use`만 반영하며, 불가 모델은 사유와 함께 비활성 표시한다.
  - 커스텀 엔드포인트 Claude 프리셋은 모든 참여자가 유효한 Claude `Use` 허용을 갖고 `backend_root`·Claude에 `Use` 거부가 없으면 허용한다(샌드박스 유지).
  - 워커가 계정 제한(허용 목록·제외 목록)을 집행하려면 `account_scope_v1`이 필요하다. 구버전 워커는 자동 선택에서 건너뛰고 직접 지정하면 거부한다. 제외 목록 방식 덕분에 전체 허용+개인 거부 상태에서도 워커에 새로 연결된 로컬 Claude 계정을 바로 쓸 수 있다.
  - Claude 계정이 오프라인이면 `Allow`·`Deny`를 유지한다. 명시적으로 삭제되면 개별 `Allow`만 지우고 `Deny`는 *"연결되지 않음"*으로 남겨 재등록해도 `Deny`가 풀리지 않게 한다.

## 3. 여러 사람이 참여하는 세션

P6 및 팀원 조종(PR #3045)과 같은 참여자 목록으로 교집합을 구한다.

```text
세션 허용 계정 = 소유자 ∩ 비개인 에이전트 프로필 ∩ 호출자 사슬 ∩ 조종 발신자
```

- 관리자 참여자가 있어도 비관리자의 `Deny`나 좁은 범위가 세션을 좁힌다. 실행에는 폴더 권한, 프로필 사용 권한, 계정 권한, 기존 샌드박스가 모두 필요하다.
- 워커는 첫 턴, 후속 턴, 히스토리 압축, 재시작 복구, 한도 전환, 유지 중인 Codex·Antigravity 러너 재사용 등 매 턴 전에 권한을 다시 확인한다.
- 실행 중인 턴에 들어온 팀원 조종 메시지의 범위가 세션보다 좁으면 #3045 경로대로 다음 턴으로 대기한다. 다음 턴에서는 권한을 잃은 발신자의 메시지만 거부하고 세션을 계속한다.
- 자동 모델 폴백은 세션이 허용하는 모델만 고르고 시도한 프리셋을 기록해 루프를 막는다.
- Claude 계정을 쓸 수 없을 때는 실제 한도 도달(자동 재개·폴백 허용), 모든 허용 계정의 재로그인 필요(자동 재개·폴백 없음), 그 외 계정 불가(자동 재개·폴백 없음)를 구분한다.

## 4. 백엔드 재로그인

**`Deny`와 전체 허용 규칙은 재로그인으로 지워지지 않는다.**

- **Claude**: 영구 계정 식별자를 따라가며 다른 계정 재로그인은 거부되므로 별도 질문이 없다.
- **Codex**: 워커가 OAuth 계정 지문과 상태(OAuth·API 키·로그아웃·알 수 없음)를 확인한다. 지문은 서버 도착 즉시 제거되어 누구에게나 로그에도 노출되지 않는다. 개별 `Allow`는 저장 시 지문에 묶여 일상 갱신은 유지되고 계정 교체(대시보드·SSH) 시 즉시 비활성화된다. 로그아웃·알 수 없음 상태에서는 새 단일 `Allow`를 저장할 수 없으며, 대시보드 로그인은 항상 OAuth로 끝나 기존 API 키 허용도 자동 해제된다.
- **Antigravity**: CLI가 계정 ID를 제공하지 않는다. 단순 재연결이나 취소는 변경이 없다. 비관리자 개별 `Allow`가 있는 컴퓨터에서 Google 코드를 제출할 때만 **"같은 계정"** / **"다른 계정, 또는 잘 모름"**을 묻고, 후자면 제출 직전 개별 `Allow`만 삭제한다.

## 5. 첫 설치 설정과 새 팀원

- **Linux 설치 스크립트(#3046)**: 새 Linux 설치는 Antigravity를 기본 포함하고 재실행 시 기존 선택을 유지한다. 다른 백엔드가 함께 선택된 설치에서는 Antigravity 다운로드가 실패해도 설치가 중단되지 않는다. 약관 동의 전까지 비활성 상태이며 `--backends claude,codex`로 다운로드를 건너뛴다.
- **첫 로그인 설정 화면**: 백엔드와 세션이 없는 새 설치에서 "Set up AI backends" 화면을 띄운다. 연결 전 CLI 상태는 중립으로 두고 연결 시 미설치가 확인되면 설치 명령을 보여 준다. 추후 비관리자 `Set up` 권한자도 쓴다.
- **새 팀원 기본 접근**: 새 설치의 `Default users`는 **모든 Claude 계정 사용**으로 시작한다. 관리자는 첫 설정 화면에서 그대로 두거나 연결된 Claude 계정으로 좁히고 Codex·Antigravity도 체크할 수 있다(비관리자 실행 불가 안내 동반). 관리자만 보이며 초기 규칙일 때만 편집 가능하다. 이후에는 **설정 > 역할 및 그룹 > Default users**에서 바꾼다.
- **초대 시 역할 없음 유지**: 1단계(2.3절)대로 초대받은 사용자는 역할 없이 시작한다(`Default users`는 폴더 관리·에이전트 사용도 포함). 관리자가 `Default users`를 부여한 뒤 적용된다.

## 6. 업그레이드 (기존 Claude 접근 유지)

- 유일한 마이그레이션(`038_backend_permissions.sql`)이 기존 모든 비관리자 역할과 새 `Default users`에 `Claude 사용 허용`을 `Deny` 없이 채운다. 구버전·신버전 워커 모두 호환된다.
- 집행, 숨김, 조종·폴백, 재로그인 보호가 모두 머지된 뒤에야 Role API 쓰기가 열리므로 집행 전 제한이 저장되지 않는다.

## 7. 알려진 제한

1. **Codex·Antigravity는 당분간 관리자만 실행 가능**: 비관리자에게 `Use`를 주어도 샌드박스 검증 전까지 안내와 함께 거부한다(#3040 원칙 유지). 이 설계는 비관리자 도구 접근을 넓히지 않으며, 향후 넓힐 때는 #3040 피드백대로 공유 Git 메타데이터 읽기 전용 바인드 제거도 함께 검토해야 한다.
2. **컴퓨터당 Codex·Antigravity 각 1계정**: 다중 Codex 풀은 후속 과제이며 Windows용 Antigravity는 범위 밖이다.
3. **감지 불가 대역 외 변경 2가지**: SSH Antigravity 계정 교체와 수동 Codex API 키 교체(역할 편집기에 명시).
4. **`Set up` 권한 범위**: 세션은 못 돌리지만 대상 계정 비활성화·재로그인·삭제와 Antigravity 약관 전체 동의가 가능하다(민감 계정은 `Deny Set up`으로 보호).
5. **기타**: 새 Linux 설치는 약관 동의 전 Antigravity CLI를 내려받는다(`--backends claude,codex`로 생략). 첫 계정 제한은 Role API PR 이후 가능하며, 모델 단위 권한과 초대 자동 역할 부여는 없다.

## 8. PR 순서 (총 17개)

PR 1(#3046), PR 2(#3048), PR 3(#3047)은 열려 있고 나머지 14개는 제안 PR이다. DB 마이그레이션은 **PR 4 하나뿐**이며 **PR #3045(`037_steering_delivery_invokers.sql`) 뒤 PR 4(`038_backend_permissions.sql`)** 순서를 지킨다. PR #3045 전에 머지할 수 있는 것은 PR 1~3뿐이다.

| 순서 | PR | 요약 | 선행 |
| --- | --- | --- | --- |
| 1 | Linux 설치 스크립트 (#3046, 열림) | Linux 기본 Antigravity 포함 | 없음 |
| 2 | 첫 로그인 설정 화면 (관리자, #3048, 열림) | 새 설치 백엔드 연결 안내 | 없음 |
| 3 | Claude 계정 중단 사유 (#3047, 열림) | 한도·재로그인·불가 사유 분리 | 없음 |
| 4 | 백엔드 권한 스키마 (`038_backend_permissions.sql`) | `role_entries` 확장 및 Claude 백필 | #3045 |
| 5 | 서버 `Use` 검사 및 노드 선택 | 세션 교집합 검사·구버전 워커 제외 | 4, #3045 |
| 6 | 백엔드·계정 `Set up` 권한 | 관리자 전용 설정 검사를 `Set up`으로 전환 | 4 |
| 7 | 워커 계정 범위 (`account_scope_v1`) | 선택·압축·복구 전 워커 권한 강제 | 3, 4, #3045 |
| 8 | 계정·사용량 가시성 필터링 | 미허용 계정 이메일·사용량 숨김 | 4 |
| 9 | 대기 조종 메시지 회수 | 권한 상실 메시지만 거부, 세션 유지 | 5, 7 |
| 10 | 세션 범위 모델 폴백 | 허용 모델만 폴백·루프 차단 | 5, 7, 8 |
| 11 | Codex OAuth 계정 확인 | 계정 교체 시 개별 `Allow` 무효화 | 5, 7 |
| 12 | Antigravity 재로그인 질문 | 코드 제출 시 계정 확인·`Allow` 정리 | 6 |
| 13 | Role API 쓰기·모순 검사 | 규칙 저장 개방 (**최초 제한 지점**) | 5~12 |
| 14 | 백엔드·계정 접근 설명 | 계정별 허용·거부와 결정 규칙 조회 | 5, 11 |
| 15 | 역할 편집기 UI | 체크박스·`Deny`·계정별 `Set up` 화면 | 13 |
| 16 | 비관리자 설정 UI | `Set up` 권한자 화면·사용 가능 역할 표시 | 2, 6, 8, 12, 15 |
| 17 | 첫 설정 새 팀원 기본 접근 | 첫 화면 관리자 전용 `Default users` 선택 | 2, 13, 15, 16 |

## 9. 로드맵(#2857) 및 P11과의 관계

1단계(#2894: P1·P2 역할·초대 무역할)와 2단계(#3008과 머지된 P2 거부 우선·모순 검사, P10 감사·접근 설명, P6 에이전트 권한·리눅스 샌드박스 #3040, 진행 중인 팀원 조종 #3045) 위에 얹힌다. 로드맵 #2857의 **P11(사용자별 모델 계정·비용)** 중 **팀 공유 설치의 백엔드 설정 위임, 계정별 접근 제어, 개인 계정 숨김** 기반을 맡는다. 사용자별 비용 집계, 개인 소유 계정(BYO), 다중 Codex 풀, 비관리자 Codex·Antigravity 샌드박스는 후속 작업으로 남긴다.

# Soulstream Multi-User Support — AI Backend Setup and Account Permissions (P11 Foundation)

This document follows [Phase 1](multi-user-phase-1.md) (#2894) and [Phase 2 Agent Permissions](multi-user-agent-permissions.md) (#3008) under [roadmap #2857](https://github.com/eiaserinnys/soulstream/issues/2857). For a team sharing one installation, it covers **delegated AI backend setup (Claude, Codex, Antigravity), per-account permissions, and first-sign-in onboarding**. The Linux installer (PR #3046), first-sign-in setup screen (PR #3048), and Claude account stop reasons (PR #3047) parts are open; the other 14 parts are proposed for maintainer review before their PRs arrive.

## 1. Problem and What Admins and Members Get

Today, connecting backends is Admin-only and fresh installs have no first-sign-in setup flow. Non-Admins share every connected Claude account and see every account's email and usage.

- **Admins** control **Set up** and **Use** independently per role. They hide private account emails and usage from unauthorized members. They connect backends and narrow default new-member access on first sign-in. They inspect allow/deny reasons per account in **Access explain**.
- **Members** manage delegated backends or accounts without full Admin rights. They see only accounts they may use or set up. They keep Claude access on upgrade.

## 2. Permission Model

This extends the existing P2 roles/groups model and `role_entries`.

- **Two independent actions**: **Set up** and **Use** do not imply or block each other. Backend-level `Set up` covers adding new accounts, accepting Antigravity terms, and central pool settings. Account-level `Set up` covers editing, deleting, re-logging in, or reconnecting an existing account.
- **Three levels**: `role_entries` adds `backend_root` (all current and future backends and accounts), `backend` (all current and future accounts on one backend), and `backend_account` (one Claude account or one computer's Codex or Antigravity account).
- **Deny wins and Admin bypass**: Evaluation matches folder and agent-profile rules, run independently for `Use` and `Set up`.
  - Admins and agent profiles with the built-in `Admin` role skip evaluation (`Deny` never blocks Admins). Disabled users receive no access.
  - Non-Admins union direct and group roles. Any `Deny` in **any** held role along `account -> backend -> backend_root` denies access. Without a `Deny`, any matching effective `Allow` grants access.
  - **Example**: Giving Engineering *Allow Use on Claude* and *Deny Use on a personal Claude account* lets members use all shared Claude accounts (including later ones) while blocking the personal account even if another role allows all Claude accounts. A child `Deny` under a parent `Allow` is valid, not a contradiction. Shadowed `Allow` entries are flagged in Contradictions, and saving a `backend_root` `Deny` requires confirmation.
- **Visibility and safeguards**:
  - Non-Admins see an account's email and usage only if they may `Use` or `Set up` it. `Set up`-only accounts display *"You can't use this account"*. Model availability and quota reflect `Use` only; unavailable models stay visible as disabled with a reason.
  - Custom-endpoint Claude presets are allowed when every participant has an effective Claude `Use` Allow and no `Use` Deny on `backend_root` or Claude (sandbox rules still apply).
  - Workers need `account_scope_v1` to enforce restricted scopes (allowlists or exclusion lists). Older workers are skipped during auto-selection and fail closed if targeted directly. Passing exclusion lists lets newly connected local Claude accounts work immediately under *"Use all except personal"*.
  - Offline Claude accounts keep both `Allow` and `Deny`. Explicit deletion removes individual `Allow` rows and retains `Deny` rows as *"Not connected"* so re-adding the account never lifts a `Deny`.

## 3. Sessions With Several People

Sessions intersect the same participants as P6 and teammate steering (PR #3045):

```text
Session allowed accounts = owner ∩ non-personal agent profile ∩ invoker chain ∩ steering senders
```

- Even with an Admin participant, a non-Admin's `Deny` or narrower scope narrows the session. Execution requires folder permission, profile-use permission, account permission, and the existing sandbox gate.
- Workers re-check permissions before every turn and before any client reuse, including history compaction, restart recovery, limit switching, and retained Codex or Antigravity runners.
- Narrower in-flight steering messages wait for the next turn via PR #3045's path. At the next turn, only queued messages whose sender lost permission are refused while the session continues.
- Automatic model fallback considers only permitted models for the session and tracks attempted presets to prevent loops.
- When no Claude account can be used, the worker separates real usage limits (allowing wake and fallback), all permitted accounts needing sign-in again (no wake or fallback), and other unavailable-account cases (no wake or fallback).

## 4. Signing In Again

**`Deny` and wildcard allow rules are never cleared on sign-in.**

- **Claude**: Permissions follow Claude's permanent account ID and mismatched re-login is rejected, so no prompt is needed.
- **Codex**: Workers check the OAuth account fingerprint and four states (OAuth, API key, signed out, unknown). The server strips the fingerprint on arrival so it never reaches users or logs. Individual `Allow` rows bind to that fingerprint: routine OAuth renewals keep working, while account swaps (dashboard or SSH) disable old `Allow` rows immediately. Saving a single-account `Allow` is refused while signed out or unknown, and dashboard login always ends in OAuth so old API-key grants stop matching automatically.
- **Antigravity**: The CLI exposes no account ID. No-op reconnects and cancelled logins change nothing. When submitting a pasted Google code on a computer with non-Admin individual `Allow` rules, Soulstream asks **"Same account"** vs **"Different account, or not sure"** and removes only individual `Allow` rules before submit if the latter is chosen.

## 5. First Setup and New Members

- **Linux installer (#3046)**: Fresh Linux installs include Antigravity by default and re-runs keep prior selections. A failed Antigravity download does not stop an install that has another backend selected. It stays disabled until Google's terms are accepted, and `--backends claude,codex` skips the download.
- **Startup screen**: Fresh installs with no connected backend and no sessions open "Set up AI backends" on first sign-in. CLI status stays neutral before Connect, showing install instructions if Connect reports a missing CLI. Non-Admin `Set up` holders gain access later.
- **New members' default access**: Fresh `Default users` starts with **Use all Claude accounts**. Admins can keep that, narrow it to connected Claude accounts, or tick Codex or Antigravity (noting non-Admins cannot run them yet). Only Admins see this section, and they can edit it only while `Default users` holds its initial rule. Later edits happen in `Settings > Roles & Groups > Default users`.
- **Invited users still start without a role**: Phase 1 (§2.3) kept invited users role-less because `Default users` also grants folder management and agent use. The choice applies once an Admin assigns `Default users`.

## 6. Upgrades (Nobody Loses Claude)

- The single migration (`038_backend_permissions.sql`) grants `Allow Use` on Claude with no `Deny` rows to all existing non-Admin roles and fresh `Default users`. It works on both old and new workers.
- Role API writes open only after enforcement, hiding, steering, fallback, and re-login protections merge, preventing premature limits.

## 7. Known Limits

1. **Only Admins can run Codex and Antigravity for now**: Non-Admin execution is refused with a clear message until sandboxes are verified (keeping #3040's principles). This proposal does not widen non-Admin tool access; per #3040 feedback, any future widening should also remove the read-only bind of shared Git metadata.
2. **One Codex and one Antigravity account per computer**: Multi-account Codex pools are deferred, and Antigravity on Windows is out of scope.
3. **Two undetected out-of-band changes**: Antigravity login swapped via SSH and manual Codex API-key swaps (disclosed in the Role Editor).
4. **`Set up` is powerful**: It cannot run sessions, but can disable, re-authenticate, or remove covered accounts and accept Antigravity terms installation-wide (protect private accounts with `Deny Set up`).
5. **Other boundaries**: Fresh Linux installs download the Antigravity CLI before terms are accepted (`--backends claude,codex` skips it). First account limits become savable only after the Role API PR. There are no per-model permissions and no auto-role on invite.

## 8. PR Order (17 PRs)

PRs 1 (#3046), 2 (#3048), and 3 (#3047) are open; the other 14 are proposed PRs from fresh `main`. Only **PR 4** adds a migration, ordered strictly as **PR #3045 (`037_steering_delivery_invokers.sql`) then PR 4 (`038_backend_permissions.sql`)**. Only PRs 1–3 can merge before PR #3045.

| Order | PR | Summary | Depends on |
| --- | --- | --- | --- |
| 1 | Linux installer (#3046, open) | Include Antigravity on Linux | None |
| 2 | First-sign-in setup screen (Admin, #3048, open) | Fresh-install backend setup screen | None |
| 3 | Claude account stop reasons (#3047, open) | Split limit, relogin, and unavailable stops | None |
| 4 | Backend permission schema (`038_backend_permissions.sql`) | Extend `role_entries`, backfill Claude `Use` | #3045 |
| 5 | Server `Use` check & node selection | Session intersection and skip older workers | 4, #3045 |
| 6 | Backend & account `Set up` permission | Replace Admin-only checks with `Set up` | 4 |
| 7 | Worker account scope (`account_scope_v1`) | Enforce scopes on select, compact, recover | 3, 4, #3045 |
| 8 | Account & usage visibility filtering | Hide unauthorized emails and usage | 4 |
| 9 | Queued steering revocation | Refuse only revoked queued messages | 5, 7 |
| 10 | Session-scoped model fallback | Permitted-only fallback without loops | 5, 7, 8 |
| 11 | Codex OAuth account check | Invalidate individual `Allow` on swap | 5, 7 |
| 12 | Antigravity re-login prompt | Ask Same/Different and clear `Allow` | 6 |
| 13 | Role API write & contradictions | Open rule writes (**first limit point**) | 5–12 |
| 14 | Access Explain for backends & accounts | Show allow/deny and deciding rule | 5, 11 |
| 15 | Role Editor UI | Checkboxes, `Deny`, per-account `Set up` | 13 |
| 16 | Non-Admin setup UI | Open setup to `Set up` holders, "Usable by" | 2, 6, 8, 12, 15 |
| 17 | New members' default access in setup | Admin-only `Default users` choice at setup | 2, 13, 15, 16 |

## 9. Roadmap (#2857) and P11

This builds on Phase 1 (#2894: P1/P2 roles, no-role-on-invite) and Phase 2 (#3008, merged P2 Deny/Contradictions, P10 audit and Access Explain, P6 agent permissions and Linux sandbox #3040, plus open teammate steering #3045). Under roadmap #2857's **P11 (per-user model accounts and usage/cost)**, this delivers **shared-installation backend setup delegation, per-account access control, and private-account hiding**. Per-user cost attribution, user-owned accounts (BYO), multi-account Codex pools, and non-Admin Codex/Antigravity sandboxes remain for later work.
