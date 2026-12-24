# Soulstream 멀티유저 지원 — AI 백엔드 설정 및 계정 권한 설계 (P11 기반)

이 문서는 [멀티유저 로드맵 #2857](https://github.com/eiaserinnys/soulstream/issues/2857) 아래 [1단계 설계](multi-user-phase-1.md)(#2894)와 [2단계 에이전트 권한 설계](multi-user-agent-permissions.md)(#3008)를 잇는다. 한 팀이 공유하는 설치에서 **AI 백엔드(Claude, Codex, Antigravity) 설정 위임, 계정별 권한, 첫 로그인 설정**을 다룬다.

선행 PR #3045(팀원 조종)와 이 설계의 PR 1~4(#3046, #3048, #3047, #3053)는 `main`에 머지되었으며, PR 6~8(#3066, #3067, #3065)은 열려 있고, 나머지 9개는 예정되어 있다. 이 개정 설계는 메인테이너 리뷰 의견을 반영한다.

## 1. 문제와 관리자·팀원이 얻는 것

지금은 백엔드 연결이 관리자 전용이고, 비관리자는 연결된 모든 Claude 계정을 함께 쓰며 모든 계정의 이메일과 사용량을 본다.

- **관리자**: 역할별로 **설정(Set up)**과 **사용(Use)**을 나누어 제어한다. 개인 계정의 이메일과 사용량을 미허용 팀원에게 숨긴다. 첫 설정 화면에서 계정을 연결하고, 안내 링크를 따라 **설정 > 역할 및 그룹 > Default users**에서 새 팀원 기본 접근을 조정한다. **접근 이유 설명(Access explain)**에서 계정별 허용·거부 이유와 결정 규칙을 확인한다.
- **팀원**: 관리자 권한 없이 위임받은 백엔드·계정만 관리한다. 본인이 쓰거나 설정할 수 있는 계정만 본다. 업그레이드해도 Claude 접근을 잃지 않는다.

## 2. 권한 모델과 `role_entries` 스키마

기존 P2 역할·그룹 모델과 `role_entries`를 확장한다.

### 2.1 세 계층과 독립 동작

- **독립된 두 동작**: **설정(Set up, `manage`)**과 **사용(Use, `use`)**은 서로 포함하거나 막지 않는다.
  - 백엔드 수준 `Set up`: 새 계정 추가(대상 없는 로그인), Antigravity 약관 동의, 중앙 풀 동기화 설정 변경, 첫 설정 화면의 해당 백엔드 표시.
  - 계정 수준 `Set up`: 기존 계정의 활성/우선순위 수정(`PATCH`), 삭제(`DELETE`), 대상 지정 재로그인, Codex·Antigravity 컴퓨터별 로그인(`node:<node_id>`).
- **세 계층과 `Deny` 허용 범위**:
  - `backend_root`(현재·향후 모든 백엔드와 계정): **`Allow`만 허용**한다(`folder_root`·`agent_profile_root`와 동일하게 루트 `Deny` 제외).
  - `backend`(한 백엔드의 현재·향후 모든 계정): `Allow`·`Deny` 모두 허용한다.
  - `backend_account`(특정 Claude 계정 `accountUuid` 소문자 또는 한 컴퓨터의 `node:<node_id>`): `Allow`·`Deny` 모두 허용한다.

### 2.2 `role_entries` 독립 동작 스키마

PR 4(#3053)의 `038_backend_permissions.sql`(이미 `main`에 머지되어 불변이며 수정·재번호 금지)이 `role_entries`에 `backend_id`, `account_key`, `account_label`, `account_identity_hash` 4개 nullable 열을 추가한다.

- **열 상호 배타 제약(`role_entries_resource_columns_check`)**:
  - `backend_id IS NOT NULL` ⇔ `resource_kind IN ('backend', 'backend_account')`
  - `account_key IS NOT NULL` ⇔ `resource_kind = 'backend_account'`
  - `account_label`은 `resource_kind = 'backend_account'`일 때만 허용
  - `account_identity_hash`는 `resource_kind = 'backend_account' AND effect = 'allow'`일 때만 허용(Codex OAuth 지문 전용; `Deny`는 항상 `NULL`)
  - 폴더·에이전트 열(`resource_id`, `category_id`, `agent_profile_id`)은 백엔드 행에서 모두 `NULL`
- **독립 동작 제약(`role_entries_effect_level_check`)**:
  - 폴더·에이전트 프로필은 단일 단계 사다리이므로 `(effect = 'allow') = (level IS NOT NULL)`을 유지한다.
  - 백엔드 3종(`backend_root`, `backend`, `backend_account`)은 `Use`와 `Set up`이 독립이므로 **`effect = 'allow'`와 `effect = 'deny'` 모두 `level IS NOT NULL AND level IN ('use', 'manage')`**를 강제한다.
- **부분 고유 인덱스(`level` 포함, `effect` 제외)**:
  - `role_backend_root (role_id, level) WHERE resource_kind = 'backend_root'`
  - `role_backend (role_id, backend_id, level) WHERE resource_kind = 'backend'`
  - `role_backend_account (role_id, backend_id, account_key, level) WHERE resource_kind = 'backend_account'`
  - `level`을 포함해 같은 자원에 `use`와 `manage`를 독립 저장할 수 있고, `effect`를 제외해 한 역할이 같은 `(자원, 동작)`에 `allow`와 `deny`를 동시에 저장하는 일을 막는다.
- **`backend_root` `Deny` 제외 처리**: 이미 머지된 `038_backend_permissions.sql`은 건드리지 않는다. (1) PR 5 리졸버(`backend_permission.ts`)가 예기치 않은 `backend_root` `deny` 행을 방어적으로 무시하고, (2) PR 11 Role API가 Zod 검증에서 `backend_root` + `deny`를 `400`으로 거부하며 다음 빈 번호의 작은 후속 마이그레이션으로 `role_entries_deny_folder_check`와 `schema.sql`에서 `'backend_root'`를 제거하고, (3) PR 13 역할 편집기 UI가 `All backends` 행에 `Deny` 제어를 두지 않는다.
- **SQL enum 미사용 및 내장 Admin 역할**: `backend_id`는 앱 계층에서 실행 가능 백엔드(`claude`, `codex`, `antigravity`)만 허용한다. 내장 `admin` 역할(`system_key = 'admin'`)에는 백엔드 행 저장을 거부한다.

### 2.3 거부 우선(`Deny wins`), 커스텀 엔드포인트, 다중 역할 안내

- **평가 규칙**: 관리자와 내장 `Admin` 에이전트 프로필은 평가를 건너뛴다(`Deny`가 관리자를 막지 않음). 비활성 사용자는 항상 거부된다. 비관리자는 직접 역할과 그룹 역할을 합산해 `Use`와 `Set up`을 각각 평가하며, 대상 계정 또는 소속 백엔드에 **어느 역할·그룹에라도 `Deny`가 있으면 거부**된다. `Deny`가 없고 대상 계정·백엔드·`backend_root` 중 유효한 `Allow`가 있으면 허용된다.
  - **예시**: 엔지니어링 역할에 `Claude 전체 사용 허용`과 `개인 Claude 계정 사용 거부`를 두면, 팀원은 모든 공용 Claude 계정(추후 추가분 포함)을 쓰지만 개인 계정은 다른 역할에 허용이 있어도 못 쓴다.
- **커스텀 엔드포인트 Claude 프리셋(`ANTHROPIC_BASE_URL` / `kimi`)**: 모든 세션 참여자가 **Claude 백엔드 수준 `Use` 허용**(`backend_root` 또는 `backend = 'claude'` `Allow Use`가 있고 `backend = 'claude'` `Deny Use`가 없음)을 가질 때만 허용한다(단일 계정 Claude `Allow`만으로는 허용되지 않으며, 기존 샌드박스 규칙은 유지된다). 머지된 PR 4(#3053)의 `canUseCustomEndpoint()`는 PR 5에서 `explain("claude", "use").allowed`로 정렬한다.
- **다중 역할 실효 권한 안내 및 모순 검사**:
  - **역할 편집기(PR 13)**: `AI backends & accounts` 제목 아래 *"여러 역할(직접·그룹 포함)을 가진 구성원은 모든 Allow의 합집합을 받으며, 어느 역할의 Deny든 모든 Allow보다 우선합니다."* 안내를 두고, 활성 `Deny` 행에 *"다른 역할·그룹보다 우선"* 표시를, 하단에 **`접근 이유 설명에서 실효 권한 확인 →`** 바로가기 링크를 둔다.
  - **모순 검사(PR 11·PR 13)**: `contradictions.ts`를 백엔드·계정 행의 `use`·`manage`별로 확장한다. 상위 `Allow` 아래 하위 `Deny`는 유효한 예외로 모순이 아니다. 반대로 같은 역할 또는 다른 역할·그룹의 `Deny`에 완전히 가려지는 `Allow`는 저장 시 `409` 확인 대화상자(대상 사용자·역할·그룹·백엔드/계정·동작 명시)와 모순 탭에 표시한다.
  - **접근 이유 설명(PR 12) 및 설정 요약(PR 14)**: `Access explain`은 사람·에이전트 프로필·세션별로 모든 직접/그룹 역할의 규칙, 결정 규칙(`[Win]`), 커스텀 엔드포인트 판정, 샌드박스 상태를 분리 표시하고, 설정의 계정 목록은 실효 규칙 기준 **"사용 가능 역할"** 요약을 보여 준다.

### 2.4 가시성 필터링(조회·변경 응답·SSE)과 수명 주기

비관리자 조회자 `V`가 백엔드 `B`의 계정 `A` 메타데이터·사용량을 볼 수 있는 조건은 `canSetUp(V, B, A) || allowsAccount(useScope(V, B), A)`이다. 모델 프리셋 사용 가능 여부와 한도 계산은 **오직 `useScope(V, B)`만** 반영한다(`Set up`-only 계정은 설정에서 *"이 계정은 사용할 수 없습니다"*로 표시되며 모델 한도에 섞이지 않는다). 숨긴 계정의 ID·이메일·사용량·차단 상태는 응답에서 제외하고, `pool`·`scoped_pools` 집계와 재설정 시각은 보이는 부분집합만으로 다시 계산한다. Codex 지문은 오케스트레이터 입구에서 제거되어 관리자를 포함한 누구에게도 반환·기록되지 않는다.

| 구분 | 대상 경로 / 스트림 | 필터링 규칙 |
| --- | --- | --- |
| **조회(Read)** | `GET /api/usage/summary`, `GET /api/nodes/:id/provider-usage[/:provider]`, `GET /api/nodes/:id/claude-auth/accounts`(`/profiles`), `GET /api/claude-auth/central/accounts`, `GET /api/backend-setup` | `canSetUp \|\| allowsAccount(useScope)` 기준으로 계정 필터링 및 `pool`/`scoped_pools` 재계산. `/api/backend-setup`은 백엔드 수준 `Set up`이 있는 백엔드와 보이는 계정 이메일만 반환. |
| **모델 프리셋** | `GET /api/nodes/:id/model-presets[?session_id=]`, MCP `list_node_model_presets` | 오직 `useScope`(또는 세션 교집합 `useScope`)만 반영. 불가 모델은 사유(`no_account_permission`)와 함께 비활성 표시. |
| **변경 응답(Mutation)** | `POST /api/usage/refresh`, `PATCH /api/claude-auth/central/accounts/:id`, `PATCH`/`DELETE /api/nodes/:id/claude-auth/accounts/:id`, `409 account_exists` | 계정 목록이나 스냅샷을 함께 반환하는 모든 변경 응답을 호출자 권한으로 필터링하고 `pool`/`scoped_pools`를 재계산한다. `Deny Set up` 대상에 대한 `PATCH`/`DELETE`는 존재 여부를 숨기기 위해 `404`가 아닌 `403`을 반환한다. `409 account_exists`는 호출자가 볼 수 없는 계정이면 `existing_account_id`를 제거한다. |
| **SSE / 실시간 스트림** | `GET /api/usage/stream` | 연결 시 인증된 조회자를 식별하고, 최초 `usage_summary` 프레임과 주기 폴링 프레임마다 최신 권한으로 투영해 전송한다. 역할·그룹·할당 변경 또는 사용자 비활성화(`broadcastAccessChange`) 시 열린 모든 `/api/usage/stream` 연결에 즉시 재투영 프레임을 푸시한다(비활성화된 사용자는 즉시 스트림 종료). 세션 SSE 스트림은 계정 목록을 싣지 않으며, 재로그인 푸시 알림은 관리자 소유자 전용을 유지한다. |

- **워커 집행(`account_scope_v1`)과 계정 삭제**: 제한 범위(`accounts`, `all_except`)는 `account_scope_v1` 워커가 필요하며 구버전 워커는 자동 선택에서 건너뛰고 직접 지정 시 거부한다. `all_except` 방식 덕분에 새로 연결된 로컬 Claude 계정도 동기화 대기 없이 바로 쓸 수 있다. 오프라인 계정은 `Allow`·`Deny`를 유지하고, 명시적으로 삭제되면 개별 `Allow`만 지우고 `Deny`는 수동 삭제 가능한 *"연결되지 않음"* 항목으로 남겨 재등록해도 `Deny`가 풀리지 않게 한다.

## 3. 여러 사람이 참여하는 세션

P6 및 팀원 조종(#3045, 머지됨)과 같은 참여자 목록으로 교집합을 구한다.

```text
세션 허용 계정 = 소유자 ∩ 비개인 에이전트 프로필 ∩ 호출자 사슬 ∩ 조종 발신자
```

- 관리자 참여자가 있어도 비관리자의 `Deny`나 좁은 범위가 세션을 좁힌다. 실행에는 폴더 권한, 프로필 사용 권한, 계정 권한, 기존 샌드박스가 모두 필요하다.
- 워커는 첫 턴, 후속 턴, 히스토리 압축(`turnAccess`를 압축 이전에 호출), 재시작 복구(지연 `turnAccess` 조회), 한도 전환, 유지 중인 Codex·Antigravity 러너 재사용 전에 매번 권한을 재검증한다.
- 실행 중인 턴에 들어온 팀원 조종 메시지의 범위가 세션보다 좁으면 #3045 경로대로 다음 턴으로 대기하고, 다음 턴에서 권한을 잃은 발신자의 메시지만 거부(`BACKEND_ACCOUNT_USE_DENIED`)하며 세션을 계속한다.
- 자동 모델 폴백은 `?session_id=`로 세션 허용 모델만 고르고 시도한 프리셋을 기록해 커스텀 엔드포인트 루프를 차단한다.
- Claude 계정 불가 중단 사유는 머지된 #3047 계약을 따른다: 실제 한도 도달(`rate_limited`, 자동 재개·폴백 허용), 모든 허용 계정 재로그인 필요(`needs_relogin` → `claude_accounts_need_relogin`, 자동 재개·폴백 없음), 그 외 불가(`no_permitted_account` / `account_unavailable` → `claude_account_unavailable`, 자동 재개·폴백 없음).

## 4. 백엔드 재로그인과 진행 중 로그인 권한 경계

**`Deny`와 전체 허용 규칙은 재로그인으로 지워지지 않는다.**

### 4.1 Claude(로컬 풀·중앙 풀 모두 계정 ID 검증)

- **로컬 노드 풀**: 재로그인 시 반환된 `accountUuid`가 대상 `account_id`와 다르면 `409 account_identity_mismatch`로 거부하고, 대상 없는 신규 로그인이 기존 계정이면 `409 account_exists`로 거부한다(PR 6에서 UUID 비교를 소문자 정규화로 통일).
- **중앙 Claude 풀(`claude_central/login_service.ts`)**: 현재 코드에는 `submitCode()`의 계정 ID 대조와 중복 검사가 빠져 있다. PR 6에서 `start()` 시 `flow.accountId`를 소문자 정규화하고, `submitCode()`가 `upsertLogin`을 호출하기 전에 (1) 대상 지정 재로그인에서 `identity.accountUuid.toLowerCase() !== flow.accountId`이면 `409 account_identity_mismatch`로 실패 처리하고, (2) 대상 없는 신규 로그인에서 이미 등록된 계정이면 `409 account_exists`(미허용 계정이면 `existing_account_id` 미노출)로 실패 처리하며, (3) `upsertLogin` 직전 `canSetUp(caller, 'claude', resolvedId)`를 재확인해 삭제 후 남은 `Deny Set up` 계정 재등록 우회도 차단한다.

### 4.2 진행 중 로그인 권한 경계(Claude 중앙·로컬, Codex, Antigravity)

로그인 시작 뒤 완료·코드 제출 전에 `Set up` 권한이 회수되거나 좁혀져도 권한 없는 자격 증명 갱신이 일어나지 않도록 오케스트레이터에서 경계를 강제한다(PR 6).

- **오케스트레이터 메모리 흐름 메타데이터**: 로그인 시작 성공 시 `{ loginId, initiatorUserId, backend, scope: "central" | nodeId, targetAccountKey }`를 메모리에 기록하고 종료·만료 시 정리한다(DB 마이그레이션 없음).
- **모든 HTTP 단계에서 실시간 `Set up` 재검사**:
  - `POST .../start`: 시작 전 실시간 `canSetUp(caller, backend, targetAccountKey)` 검사.
  - `GET .../:login_id`: 관리자 또는 여전히 실시간 `Set up`을 가진 `initiatorUserId`만 상태 조회 허용(회수 시 `403`).
  - `POST .../:login_id/code`(Claude 중앙·로컬, Antigravity): 토큰 교환, 워커 CLI 코드 전달, Antigravity `Allow` 삭제 직전에 호출자가 `initiatorUserId`(또는 관리자)이고 비활성화되지 않았으며 실시간 `Set up`을 유지하는지 재검사한다. 권한이 회수되었으면 `403`을 반환하고 **진행 중 흐름을 즉시 취소**해 토큰 교환·저장을 원천 차단한다. 중앙 Claude는 Anthropic 프로필 조회 뒤 `upsertLogin` 직전에도 `resolvedId`에 대해 한 번 더 확인한다.
  - `DELETE .../:login_id`: 관리자 또는 시작자 본인의 취소는 항상 허용한다.
- **권한 변경 시 선제 취소(`broadcastAccessChange`, Codex 기기 코드 흐름 대응)**: Codex(`codex login --device-auth`, `expectsCode: false`)는 Soulstream에 `/code` 제출 단계가 없고 워커 CLI가 OpenAI를 직접 폴링한다. 따라서 역할·그룹·할당 변경이나 사용자 비활성화가 일어날 때 오케스트레이터가 활성 흐름 목록을 훑어 `Set up`을 잃은 비관리자 시작자의 흐름을 즉시 취소(중앙 취소 또는 워커 CLI 프로세스 트리 종료)하고 감사 로그를 남긴다. 워커 일시 단절이나 취소 전달 직전 수 밀리초 경합의 잔여 창에서도 Codex OAuth 지문 검사와 샌드박스 게이트가 추가 보호를 제공한다.

### 4.3 Codex·Antigravity 재로그인 보호(역할 편집기 뒤로 배치)

두 보호는 롤아웃 계획에 유지하되 **역할 편집기와 비관리자 설정 UI 이후(PR 15~16, 최종 배포 전)**로 배치한다.

- **이 순서가 안전한 이유**: 비관리자는 검증된 샌드박스가 생길 때까지 Codex·Antigravity 세션을 실행할 수 없다. 또한 머지된 `backend_permission.ts`는 지문이 일치하지 않는 Codex 단일 계정 `Allow`를 무시하므로, PR 11(Role API)과 PR 13(역할 편집기)은 PR 15가 머지되기 전까지 **Codex 단일 계정 `Allow` 저장을 `409`로 막고 UI에서 비활성 표시**한다(백엔드 수준 `Set up`/`Use`와 `Deny`는 즉시 사용 가능). Antigravity는 사용량에 이메일 PII가 없고 `Set up`은 관리자가 명시적으로 위임한 사용자만 가지며, PR 16이 최종 배포 전 머지된다. `Access explain`(PR 12)은 PR 15를 기다리지 않고 먼저 출시되며, PR 15가 머지될 때 *"Stale Codex account grant"* 판정 사유를 덧붙인다.
- **Codex(PR 15)**: 워커가 OAuth 지문과 4가지 상태(`oauth`, `api_key`, `signed_out`, `unknown`)를 보고하고 서버 입구에서 지문을 제거한다. 개별 `Allow`(`use`·`manage`)는 지문에 묶여 일상 갱신은 유지되고 계정 교체(대시보드·SSH) 시 즉시 비활성화된다. `signed_out`/`unknown`에서는 단일 `Allow` 저장을 거부한다.
- **Antigravity(PR 16)**: 단순 재연결·취소는 변경이 없다. 비관리자 개별 `Allow`(`use` 또는 `manage`)가 있는 컴퓨터에서 Google 코드를 제출할 때만 **"같은 계정"** / **"다른 계정, 또는 잘 모름"** 선택을 서버(`409`)와 UI에서 강제하고, 후자면 코드 전달 직전 개별 `Allow`만 삭제한다(`Deny`·전체 허용 유지).

## 5. 첫 설치 설정과 새 팀원

- **Linux 설치 스크립트(#3046, 머지됨)**: 새 Linux 설치는 Antigravity를 기본 포함하고 재실행 시 기존 선택을 유지하며, 다른 백엔드가 함께 선택된 경우 다운로드 실패로 설치가 중단되지 않는다. 약관 동의 전까지 비활성 상태이며 `--backends claude,codex`로 생략할 수 있다.
- **첫 로그인 설정 화면(#3048 머지됨, PR 14에서 비관리자 확장)**: 백엔드와 세션이 없는 새 설치에서 "Set up AI backends" 화면을 띄운다. PR 14에서 백엔드 수준 `Set up` 권한자에게도 열며, 보이는 계정 이메일만 표시한다.
- **새 팀원 기본 접근(한 줄 설정 안내로 단순화)**: 새 설치의 `Default users`는 마이그레이션 `038`에 의해 **모든 Claude 계정 사용**으로 시작한다. 첫 설정 화면에 별도 선택기를 중복 배치하지 않고, 관리자에게만 하단에 **한 줄 안내**를 표시한다: *"Default users 역할이 부여된 새 팀원은 모든 Claude 계정을 사용할 수 있습니다. 설정 > 역할 및 그룹 > Default users에서 바꿀 수 있습니다."* 실제 편집은 설정의 역할 편집기에서 일관되게 수행한다.
- **초대 시 역할 없음 유지**: 1단계(2.3절)대로 초대받은 사용자는 역할 없이 시작하며, 관리자가 `Default users` 등을 부여한 뒤 적용된다.

## 6. 업그레이드, PR 4(#3053) 호환성 및 새 역할 기본값 전환 시점

- **PR 4(#3053, 머지됨)의 업그레이드·하위 호환성**:
  - `038_backend_permissions.sql`이 기존 모든 비관리자 역할과 새 `Default users`에 `('backend', 'claude', 'use', 'allow')`를 `Deny` 없이 채운다.
  - `roleCatalog()`는 폴더·에이전트 항목만 반환하고, `POST /api/admin/roles`는 기존 역할 수정 시 폴더·에이전트 행만 갱신해 **저장된 백엔드 행을 보존**한다.
  - 중간 PR(PR 5~13) 동안 구버전 역할 편집기로 새 역할을 만들 때(`!b.id`) Claude 접근이 끊기지 않도록 `POST /api/admin/roles`가 자동으로 `('backend', 'claude', 'use', 'allow')`를 넣는다.
- **새 역할의 자동 Claude `Use` 부여 종료 시점(`replaceBackendEntries` 전환)**:
  - 기존 `role_routes.ts`의 `replaceAgentEntries` 패턴을 그대로 따른다.
  - **PR 11(Role API 쓰기)**에서 `POST /api/admin/roles`에 선택 필드 `replaceBackendEntries?: boolean`과 백엔드 항목 스키마를 추가한다.
    - `replaceBackendEntries: true`이거나 백엔드 항목을 함께 보낸 요청: 기존 역할은 백엔드 행을 제출 내용으로 교체하고, **새 역할(`!b.id`)은 제출한 백엔드 항목만 저장하며 자동 Claude `Use`를 넣지 않는다**(빈 목록이면 백엔드 권한 없음).
    - `replaceBackendEntries`와 백엔드 항목이 모두 없는 레거시 요청(PR 11과 PR 13 사이 구버전 UI 포함): PR 4의 하위 호환 동작(기존 역할 백엔드 보존, 새 역할 자동 Claude `Use`)을 유지한다.
  - **PR 13(역할 편집기 UI)**에서 새 역할 생성 시 백엔드 체크박스를 모두 비운 상태로 시작하고 모든 저장 요청에 `replaceBackendEntries: true`를 보낸다. 즉, **PR 13 머지 시점이 대시보드에서 새 역할이 기본 Claude `Use`를 더 이상 자동 부여받지 않는 정확한 전환점**이다(새 설치의 `Default users`는 `038` 기본값을 유지).

## 7. 알려진 제한

1. **Codex·Antigravity는 당분간 관리자만 실행 가능**: 비관리자에게 `Use`를 주어도 샌드박스 검증 전까지 안내와 함께 거부한다(#3040 원칙 유지). 향후 비관리자 도구 접근을 넓힐 때는 #3040 피드백대로 공유 Git 메타데이터 읽기 전용 바인드 제거도 함께 검토해야 한다.
2. **컴퓨터당 Codex·Antigravity 각 1계정**: 다중 Codex 풀은 후속 과제이며 Windows용 Antigravity는 범위 밖이다.
3. **감지 불가 대역 외 변경 2가지**: SSH Antigravity 계정 교체와 수동 Codex API 키 교체(역할 편집기에 명시).
4. **`Set up` 권한 범위**: 세션은 못 돌리지만 대상 계정 비활성화·재로그인·삭제와 Antigravity 약관 전체 동의가 가능하다(민감 계정은 `Deny Set up`으로 보호).
5. **기타**: 새 Linux 설치는 약관 동의 전 Antigravity CLI를 내려받는다(`--backends claude,codex`로 생략). 첫 계정 제한은 PR 11(Role API) 이후 가능하며, 모델 단위 권한과 초대 자동 역할 부여는 없다.

## 8. PR 현황 및 순서 (총 16개: 4개 머지됨 + 3개 열림 + 9개 예정)

선행 PR **#3045(`037_steering_delivery_invokers.sql`)**와 **PR 1~4(#3046, #3048, #3047, #3053)**는 `main`에 머지되었다. DB 마이그레이션은 머지된 `038_backend_permissions.sql`(불변)과 PR 11의 작은 제약 정렬 마이그레이션(`role_entries_deny_folder_check`에서 `'backend_root'` 제거) 두 개뿐이다. 원하시면 인접 PR(`9+10`, `11+12`)은 리뷰 편의를 위해 합칠 수 있다.

| 순서 | PR | 상태 | 요약 | 선행 |
| --- | --- | --- | --- | --- |
| 선행 | 팀원 조종 (#3045) | **머지됨** | `037_steering_delivery_invokers.sql` 및 조종 권한 | 없음 |
| 1 | Linux 설치 스크립트 (#3046) | **머지됨** | Linux 기본 Antigravity 포함 및 재실행 보존 | 없음 |
| 2 | 첫 로그인 설정 화면 (#3048) | **머지됨** | 새 설치 관리자용 백엔드 연결 화면 | 없음 |
| 3 | Claude 계정 중단 사유 (#3047) | **머지됨** | 한도·재로그인·불가 중단 사유 분리 | 없음 |
| 4 | 백엔드 권한 스키마 (#3053) | **머지됨** | `038_backend_permissions.sql`, 레거시 호환, Claude 백필 | #3045 |
| 5 | 서버 `Use` 검사 및 노드 선택 | 예정 | 세션 교집합, 구버전 워커 제외, 커스텀 엔드포인트 백엔드 수준 정렬, `backend_root` `Deny` 방어 무시 | 4, #3045 |
| 6 | 백엔드·계정 `Set up` 권한 (#3066) | **열림** | `Set up` 전환, 중앙 Claude 재로그인 ID 검증, 진행 중 로그인 권한 경계·선제 취소 | 4 |
| 7 | 워커 계정 범위 (`account_scope_v1`) (#3067) | **열림** | 선택·압축·재시작 복구·유지 러너 전 워커 권한 강제 | 3, 4, #3045 |
| 8 | 조회·변경 응답·SSE 가시성 필터링 (#3065) | **열림** | 조회·`PATCH`/`DELETE`/refresh 응답·`/api/usage/stream` 실시간 재투영 필터링 | 4 |
| 9 | 대기 조종 메시지 회수 | 예정 | 권한 상실 메시지만 거부, 세션 유지 | 5, 7 |
| 10 | 세션 범위 모델 폴백 | 예정 | 허용 모델만 폴백·시도 프리셋 추적으로 루프 차단 | 5, 7, 8 |
| 11 | Role API 쓰기·모순 검사·전환 플래그 | 예정 | 규칙 저장 개방(**최초 제한 지점**), `backend_root` `Deny` 금지 제약, `replaceBackendEntries` 전환, 백엔드 모순 검사 | 5~10 |
| 12 | 백엔드·계정 접근 설명 | 예정 | 다중 역할·그룹·세션별 허용·거부, 커스텀 엔드포인트, 샌드박스 설명 | 5 |
| 13 | 역할 편집기 UI | 예정 | 체크박스·`Deny`·계정별 `Set up`, 다중 역할 안내, `replaceBackendEntries: true` 전환 | 11 |
| 14 | 비관리자 설정 UI 및 첫 설정 안내 | 예정 | `Set up` 권한자 화면, "사용 가능 역할", 첫 설정 한 줄 `Default users` 안내 | 2, 6, 8, 13 |
| 15 | Codex OAuth 계정 확인 *(역할 편집기 뒤)* | 예정 | 4상태 지문 바인딩, 단일 Codex `Allow` 활성화, Access Explain 사유 추가 | 5, 7, 11, 12, 13 |
| 16 | Antigravity 재로그인 질문 *(역할 편집기 뒤)* | 예정 | 코드 제출 시 같은/다른 계정 확인 및 개별 `Allow` 정리 | 6, 14 |

## 9. 로드맵(#2857) 및 P11과의 관계

1단계(#2894: P1·P2 역할·초대 무역할)와 2단계(#3008과 머지된 P2 거부 우선·모순 검사, P10 감사·접근 설명, P6 에이전트 권한·리눅스 샌드박스 #3040, 팀원 조종 #3045) 위에 얹힌다. 로드맵 #2857의 **P11(사용자별 모델 계정·비용)** 중 **팀 공유 설치의 백엔드 설정 위임, 계정별 접근 제어, 개인 계정 숨김** 기반을 맡는다. 사용자별 비용 집계, 개인 소유 계정(BYO), 다중 Codex 풀, 비관리자 Codex·Antigravity 샌드박스는 후속 작업으로 남긴다.

# Soulstream Multi-User Support — AI Backend Setup and Account Permissions (P11 Foundation)

This document follows [Phase 1](multi-user-phase-1.md) (#2894) and [Phase 2 Agent Permissions](multi-user-agent-permissions.md) (#3008) under [roadmap #2857](https://github.com/eiaserinnys/soulstream/issues/2857). For a team sharing one installation, it covers **delegated AI backend setup (Claude, Codex, Antigravity), per-account permissions, and first-sign-in onboarding**.

Prerequisite PR #3045 (teammate steering) and PRs 1–4 of this plan (#3046, #3048, #3047, #3053) are merged on `main`. PRs 6–8 (#3066, #3067, #3065) are open, and the other nine are planned. This revised document incorporates maintainer review feedback.

## 1. Problem and What Admins and Members Get

Today, connecting backends is Admin-only, and non-Admins share every connected Claude account and see every account's email and usage.

- **Admins** control **Set up** and **Use** independently per role. They hide private account emails and usage from unauthorized members. They connect backends on the first-sign-in screen and follow a one-line pointer to **Settings > Roles & Groups > Default users** to adjust default new-member access. They inspect allow/deny reasons and deciding rules per account in **Access explain**.
- **Members** manage delegated backends or accounts without full Admin rights. They see only accounts they may use or set up. They keep Claude access on upgrade.

## 2. Permission Model and `role_entries` Schema

This extends the existing P2 roles/groups model and `role_entries`.

### 2.1 Three Levels and Independent Actions

- **Two independent actions**: **Set up (`manage`)** and **Use (`use`)** do not imply or block each other.
  - Backend-level `Set up`: adding a new account (untargeted login), accepting Antigravity terms, changing central pool sync settings, and viewing that backend on the startup setup screen.
  - Account-level `Set up`: updating (`PATCH`), deleting (`DELETE`), or targeted re-login on an existing account, plus per-computer Codex/Antigravity sign-in (`node:<node_id>`).
- **Three levels and where `Deny` applies**:
  - `backend_root` (all current and future backends and accounts): **`Allow` only** (root `Deny` is excluded, matching `folder_root` and `agent_profile_root`).
  - `backend` (all current and future accounts on one backend): supports both `Allow` and `Deny`.
  - `backend_account` (one lowercased Claude `accountUuid` or one computer's `node:<node_id>`): supports both `Allow` and `Deny`.

### 2.2 `role_entries` Independent Action Schema

Merged migration `038_backend_permissions.sql` from PR 4 (#3053 — already on `main` and immutable; never edit or renumber) adds four nullable columns to `role_entries`: `backend_id`, `account_key`, `account_label`, and `account_identity_hash`.

- **Column mutual exclusion (`role_entries_resource_columns_check`)**:
  - `backend_id IS NOT NULL` ⇔ `resource_kind IN ('backend', 'backend_account')`
  - `account_key IS NOT NULL` ⇔ `resource_kind = 'backend_account'`
  - `account_label` allowed only when `resource_kind = 'backend_account'`
  - `account_identity_hash` allowed only when `resource_kind = 'backend_account' AND effect = 'allow'` (Codex OAuth fingerprint only; `Deny` always stores `NULL`)
  - Folder and agent columns (`resource_id`, `category_id`, `agent_profile_id`) remain `NULL` on backend rows.
- **Independent action constraint (`role_entries_effect_level_check`)**:
  - Folder and agent-profile rows keep their single-ladder rule `(effect = 'allow') = (level IS NOT NULL)`.
  - Backend rows (`backend_root`, `backend`, `backend_account`) require **`level IS NOT NULL AND level IN ('use', 'manage')` for both `effect = 'allow'` and `effect = 'deny'`** so a role can deny `Use` without denying `Set up` and vice versa.
- **Partial unique indexes (include `level`, exclude `effect`)**:
  - `role_backend_root (role_id, level) WHERE resource_kind = 'backend_root'`
  - `role_backend (role_id, backend_id, level) WHERE resource_kind = 'backend'`
  - `role_backend_account (role_id, backend_id, account_key, level) WHERE resource_kind = 'backend_account'`
  - Including `level` lets one role store independent `use` and `manage` rows on the same resource; excluding `effect` prevents storing both `allow` and `deny` on the exact same `(resource, action)` cell.
- **Excluding `backend_root` `Deny`**: Merged `038_backend_permissions.sql` is never edited. Instead: (1) PR 5's resolver (`backend_permission.ts`) defensively ignores any unexpected `backend_root` `deny` row; (2) PR 11's Role API rejects `backend_root` + `deny` with `400` in Zod validation and adds a tiny idempotent follow-up migration (next free number) tightening `role_entries_deny_folder_check` and `schema.sql` to omit `'backend_root'`; and (3) PR 13's Role Editor omits any Deny control on `All backends`.
- **No SQL backend enum & built-in Admin role**: Application validation accepts runnable backends (`claude`, `codex`, `antigravity`). Stored backend entries are refused on the built-in `admin` role (`system_key = 'admin'`).

### 2.3 `Deny`-Wins Precedence, Custom Endpoints, and Multi-Role Guidance

- **Evaluation**: Admins and agent profiles with the built-in `Admin` role skip evaluation (`Deny` never blocks Admins). Disabled users receive no access. Non-Admins union direct and group roles and evaluate `Use` and `Set up` independently: any `Deny` in **any** held role on the target account or its backend denies access; without a `Deny`, any effective `Allow` on the account, backend, or `backend_root` grants access.
  - **Example**: Giving Engineering *Allow Use on Claude* and *Deny Use on a personal Claude account* lets members use all shared Claude accounts (including later ones) while blocking the personal account even if another role allows all Claude accounts.
- **Custom-endpoint Claude presets (`ANTHROPIC_BASE_URL` / `kimi`)**: Allowed only when every session participant holds **Claude backend-level `Use` Allow** (`backend_root` or `backend = 'claude'` `Allow Use` with no `backend = 'claude'` `Deny Use`). Single-account Claude `Allow` grants do **not** cover custom-endpoint presets (sandbox rules still apply). PR 5 aligns `canUseCustomEndpoint()` from merged PR 4 (#3053) to `explain("claude", "use").allowed`.
- **Multi-role effective permission guidance and Contradictions**:
  - **Role Editor (PR 13)**: Displays a plain-language combination line under `AI backends & accounts` (*"Members with multiple roles (direct or via groups) receive the union of all Allows; any Deny in any role overrides Allow everywhere."*), labels active `Deny` rows *"Overrides other roles and groups"*, and includes a one-click **`Check effective access in Access explain →`** link.
  - **Contradictions (PR 11 & PR 13)**: Extends `contradictions.ts` to backend/account entries per action (`use` and `manage` separately). A child `Deny` under a parent `Allow` is a valid exception, not a contradiction. Any `Allow` completely shadowed by a same-role or cross-role/group `Deny` triggers the existing `409` confirmation dialog (naming affected people/profiles, roles, groups, backend/account, and action) and appears in the Contradictions tab.
  - **Access Explain (PR 12) and Settings summary (PR 14)**: `Access explain` lists every direct and group-inherited role, its nearest rule, the deciding `[Win]` rule, custom-endpoint evaluation, and the separate sandbox status line; Settings shows an effective **"Usable by"** role summary per account.

### 2.4 Visibility Filtering (Reads, Mutation Responses, and SSE) and Lifecycle

For a non-Admin viewer `V`, account `A` of backend `B` is visible in account/usage metadata iff `canSetUp(V, B, A) || allowsAccount(useScope(V, B), A)`. Model-preset availability and quota headroom reflect **`useScope(V, B)` only** (`Set up`-only accounts remain visible in Settings badged *"You can't use this account"* without leaking into model headroom). Hidden accounts' IDs, emails, usage, and block states are omitted, and `pool` / `scoped_pools` counts and reset times are recomputed solely from `V`'s visible subset. The Codex fingerprint is stripped at orchestrator ingress and never returned to any user (Admins included) or logged.

| Surface Category | Routes / Streams | Filtering Rule |
| --- | --- | --- |
| **Reads** | `GET /api/usage/summary`, `GET /api/nodes/:id/provider-usage[/:provider]`, `GET /api/nodes/:id/claude-auth/accounts` (`/profiles`), `GET /api/claude-auth/central/accounts`, `GET /api/backend-setup` | Filter accounts by `canSetUp \|\| allowsAccount(useScope)` and recompute `pool` / `scoped_pools`. `/api/backend-setup` returns only backends with backend-level `Set up` and visible account emails. |
| **Model presets** | `GET /api/nodes/:id/model-presets[?session_id=]`, MCP `list_node_model_presets` | Project strictly through `useScope` (or intersected session `useScope`). Unavailable models stay visible as disabled with `no_account_permission`. |
| **Mutation responses** | `POST /api/usage/refresh`, `PATCH /api/claude-auth/central/accounts/:id`, `PATCH`/`DELETE /api/nodes/:id/claude-auth/accounts/:id`, `409 account_exists` | Every mutation response echoing an account list or usage snapshot is filtered and its `pool` / `scoped_pools` recomputed for the caller. `PATCH`/`DELETE` on a `Deny Set up` target returns `403` (never `404`) to avoid leaking existence. `409 account_exists` omits `existing_account_id` if the caller cannot see that account. |
| **SSE / Live streams** | `GET /api/usage/stream` | Authenticate viewer on connect; project the initial `usage_summary` frame and every polled tick against live permissions. Hook `broadcastAccessChange` so any role/group/assignment/user-disable edit immediately pushes a freshly projected `usage_summary` frame to open streams (and closes streams for disabled users). Session SSE streams carry no account lists, and relogin push notifications target the Admin owner only. |

- **Worker enforcement (`account_scope_v1`) and account deletion**: Restricted scopes (`accounts`, `all_except`) require `account_scope_v1` workers; older workers are skipped during auto-selection and fail closed if targeted directly. Passing `all_except` lets newly connected local Claude accounts work immediately without waiting for orchestrator sync. Offline Claude accounts keep both `Allow` and `Deny`; explicit deletion removes individual `Allow` rows and retains `Deny` rows as manually removable *"Not connected"* entries so re-adding the account never lifts a `Deny`.

## 3. Sessions With Several People

Sessions intersect the same participants as P6 and teammate steering (#3045, merged):

```text
Session allowed accounts = owner ∩ non-personal agent profile ∩ invoker chain ∩ steering senders
```

- Even with an Admin participant, a non-Admin's `Deny` or narrower scope narrows the session. Execution requires folder permission, profile-use permission, account permission, and the existing sandbox gate.
- Workers re-check permissions before every turn and before any client reuse, including history compaction (`turnAccess` runs before compaction), restart recovery (lazy `turnAccess`), limit switching, and retained Codex or Antigravity runners.
- Narrower in-flight steering messages wait for the next turn via #3045's path; at the next turn, only queued messages whose sender lost permission are refused (`BACKEND_ACCOUNT_USE_DENIED`) while the session continues.
- Automatic model fallback queries `?session_id=` for permitted models only and tracks attempted presets to prevent custom-endpoint loops.
- Unusable-Claude stop reasons follow merged #3047: real usage limits (`rate_limited`, allowing wake and fallback), all permitted accounts needing sign-in (`needs_relogin` → `claude_accounts_need_relogin`, no wake or fallback), and other unavailable cases (`no_permitted_account` / `account_unavailable` → `claude_account_unavailable`, no wake or fallback).

## 4. Backend Re-Login and In-Flight Login Authorization Boundaries

**`Deny` and wildcard allow rules are never cleared on sign-in.**

### 4.1 Claude (Account ID Verification on Both Local and Central Pools)

- **Local node pool**: Rejects targeted re-login mismatch (`409 account_identity_mismatch`) and untargeted duplicates (`409 account_exists`), normalized to lowercase UUID comparison in PR 6.
- **Central Claude pool (`claude_central/login_service.ts`)**: Currently `submitCode()` omits both checks and calls `upsertLogin` directly. PR 6 normalizes `flow.accountId` to lowercase on `start()`, and before `upsertLogin`: (1) fails targeted re-login with `409 account_identity_mismatch` if `identity.accountUuid.toLowerCase() !== flow.accountId`; (2) fails untargeted login with `409 account_exists` if the account already exists (omitting `existing_account_id` when hidden); and (3) re-verifies live `canSetUp(caller, 'claude', resolvedId)` so a user cannot re-add an account covered by a retained `Deny Set up` rule.

### 4.2 Authorization Boundaries During In-Flight Login (Claude Central, Claude Local, Codex, Antigravity)

If `Set up` permission is revoked or narrowed after a login flow starts and before completion, PR 6 enforces deterministic orchestrator boundaries:

- **In-memory flow metadata**: On login start, the orchestrator records `{ loginId, initiatorUserId, backend, scope: "central" | nodeId, targetAccountKey }` and prunes it on terminal state or expiry (no DB migration).
- **Live `Set up` re-check at every HTTP boundary**:
  - `POST .../start`: requires live `canSetUp(caller, backend, targetAccountKey)`.
  - `GET .../:login_id`: requires Admin or `initiatorUserId` still holding live `Set up` (returns `403` if revoked).
  - `POST .../:login_id/code` (Claude Central, Claude Local, Antigravity): re-verifies caller is Admin or non-disabled `initiatorUserId` still holding live `Set up` **before** exchanging the OAuth code, writing to worker CLI stdin, or clearing Antigravity `Allow` rows. If revoked, replies `403` and **immediately cancels the flow** so no token is exchanged or persisted. Central Claude also re-checks `canSetUp(caller, 'claude', resolvedId)` right before `upsertLogin`.
  - `DELETE .../:login_id`: always allowed for Admin or the flow's initiator.
- **Proactive cancellation on access change (`broadcastAccessChange`, covering Codex device-code login)**: Because Codex (`codex login --device-auth`, `expectsCode: false`) has no `/code` submission endpoint and polls OpenAI directly from the worker CLI, `broadcastAccessChange` scans active in-flight flows on any role/group/assignment/user-disable change and immediately cancels flows whose non-Admin initiator lost `Set up` (terminating the worker CLI process tree and writing an audit log). For the narrow residual window if a worker is disconnected or completes during the milliseconds before cancellation arrives, Codex OAuth identity binding and the non-Admin sandbox gate still protect execution and grants.

### 4.3 Codex and Antigravity Re-Login Protections (Moved After Role Editor)

Both protections stay in this rollout plan and merge **before final deployment**, placed **after** the Role Editor and non-Admin setup UI (PRs 15–16).

- **Why this ordering is safe**: Non-Admins cannot execute Codex or Antigravity until verified sandboxes exist. Because merged `backend_permission.ts` already ignores Codex single-account `Allow` rows without a matching live hash, PR 11 (Role API) refuses single-account Codex `Allow` (`409`) and PR 13 (Role Editor) disables it until PR 15 wires live identity reporting (backend-level Codex `Set up`/`Use` and `Deny` work immediately). Antigravity exposes no email PII in usage data, `Set up` is explicitly Admin-delegated, and PR 16 merges before final deployment. Access Explain (PR 12) ships without waiting on PR 15, and PR 15 adds the *"Stale Codex account grant"* deciding reason when it lands.
- **Codex (PR 15)**: Workers report the OAuth fingerprint (stripped at server ingress) and four explicit states (`oauth`, `api_key`, `signed_out`, `unknown`). Individual `Allow` rows (`use` and `manage`) bind to that fingerprint so routine renewals keep working while swaps (dashboard or SSH) disable old `Allow` rows immediately; saving single-account `Allow` is refused while `signed_out` or `unknown`.
- **Antigravity (PR 16)**: No-op reconnects and cancelled logins change nothing. When submitting a pasted Google code on a computer with non-Admin individual `Allow` rows (`use` or `manage`), both UI and server (`409`) require choosing **"Same account"** vs **"Different account, or not sure"** and atomically delete individual `Allow` rows before submit when the latter is chosen (`Deny` and wildcard rules stay).

## 5. First Setup and New Members

- **Linux installer (#3046, merged)**: Fresh Linux installs include Antigravity by default, re-runs preserve prior selections, failed Antigravity downloads do not fail multi-backend installs, Antigravity stays disabled until terms are accepted, and `--backends claude,codex` skips the download.
- **Startup screen (#3048 merged; non-Admin access in PR 14)**: Fresh installs with no connected backend and no sessions open "Set up AI backends". PR 14 opens it to backend-level `Set up` holders, showing only visible account emails.
- **New members' default access (one-line Settings pointer)**: Fresh `Default users` starts with **Use all Claude accounts** from migration `038`. Instead of duplicating a role picker inside first setup, Admins see a single line below the backend list: *"New members assigned the Default users role can use all Claude accounts. Change this in Settings > Roles & Groups > Default users."* Non-Admin `Set up` holders do not see this line, and all role editing stays in Settings.
- **Invited users still start without a role**: Phase 1 (§2.3) stays unchanged; `Default users` applies once an Admin assigns it.

## 6. Upgrades, PR 4 (#3053) Compatibility, and New-Role Claude Default Cutover

- **Merged PR 4 (#3053) compatibility**:
  - `038_backend_permissions.sql` grants `('backend', 'claude', 'use', 'allow')` (no `Deny` rows) to all existing non-Admin roles and fresh `Default users`.
  - `roleCatalog()` returns folder/agent entries only, and `POST /api/admin/roles` deletes only folder/agent entries on edit, **preserving stored backend entries untouched**.
  - On new role creation (`!b.id`), PR 4 automatically inserts `('backend', 'claude', 'use', 'allow')` so roles created in the legacy Role Editor during intermediate PRs (PRs 5–13) do not lose Claude access.
- **Exact cutover stopping automatic Claude `Use` on new roles (`replaceBackendEntries`)**:
  - Mirrors the existing `replaceAgentEntries` contract in `role_routes.ts`.
  - **PR 11 (Role API write)** adds optional `replaceBackendEntries?: boolean` and backend entry schemas to `POST /api/admin/roles`:
    - When `replaceBackendEntries: true` or any backend entry is sent: existing roles replace backend entries with the submitted list, and **new roles (`!b.id`) store strictly the submitted backend entries with no automatic Claude `Use` grant** (empty = zero backend access).
    - When both `replaceBackendEntries` and backend entries are omitted (legacy callers between PR 11 and PR 13): PR 4 compatibility stays active (preserve backend rows on edit; auto-insert Claude `Use` on new role).
  - **PR 13 (Role Editor UI)** initializes new roles with no backend checkboxes ticked and sends `replaceBackendEntries: true` on every save — **the exact UI cutover where dashboard-created new roles stop automatically receiving default Claude `Use`** (fresh-install `Default users` still gets Claude `Use` from migration `038`).

## 7. Known Limits

1. **Only Admins can run Codex and Antigravity for now**: Non-Admin execution is refused with a clear message until sandboxes are verified (keeping #3040's principles). Any future widening of non-Admin tool access should also review removing the read-only bind of shared Git metadata per #3040 feedback.
2. **One Codex and one Antigravity account per computer**: Multi-account Codex pools are deferred, and Antigravity on Windows is out of scope.
3. **Two undetected out-of-band changes**: Antigravity login swapped via SSH and manual Codex API-key swaps (disclosed in the Role Editor).
4. **`Set up` is powerful**: It cannot run sessions, but can disable, re-authenticate, or remove covered accounts and accept Antigravity terms installation-wide (protect private accounts with `Deny Set up`).
5. **Other boundaries**: Fresh Linux installs download the Antigravity CLI before terms are accepted (`--backends claude,codex` skips it). First account limits become savable only after PR 11 (Role API). There are no per-model permissions and no auto-role on invite.

## 8. PR Status and Rollout Order (16 PRs: 4 Merged + 3 Open + 9 Planned)

Prerequisite **PR #3045 (`037_steering_delivery_invokers.sql`)** and **PRs 1–4 (#3046, #3048, #3047, #3053)** are merged on `main`. Migrations are limited to already-merged `038_backend_permissions.sql` (immutable) and a tiny follow-up constraint migration in PR 11 dropping `'backend_root'` from `role_entries_deny_folder_check`. Adjacent pairs (`9+10`, `11+12`) can be combined if preferred for review.

| Order | PR | Status | Summary | Depends on |
| --- | --- | --- | --- | --- |
| Prereq | Teammate steering (#3045) | **Merged** | `037_steering_delivery_invokers.sql` and steering permissions | None |
| 1 | Linux installer (#3046) | **Merged** | Include Antigravity on Linux, keep prior selections | None |
| 2 | First-sign-in setup screen (#3048) | **Merged** | Fresh-install Admin backend setup screen | None |
| 3 | Claude account stop reasons (#3047) | **Merged** | Split limit, relogin, and unavailable stops | None |
| 4 | Backend permission schema (#3053) | **Merged** | `038_backend_permissions.sql`, legacy compat, Claude backfill | #3045 |
| 5 | Server `Use` check & node selection | Planned | Session intersection, skip older workers, align custom-endpoint to backend-level Claude `Use`, ignore `backend_root` `Deny` | 4, #3045 |
| 6 | Backend & account `Set up` permission (#3066) | **Open** | Replace Admin checks with `Set up`, central Claude re-login ID check, in-flight login auth & proactive cancel | 4 |
| 7 | Worker account scope (`account_scope_v1`) (#3067) | **Open** | Enforce scopes on select, compact, restart recovery, retained runners | 3, 4, #3045 |
| 8 | Read, mutation & SSE visibility filtering (#3065) | **Open** | Filter reads, `PATCH`/`DELETE`/refresh responses, and `/api/usage/stream` live re-projection | 4 |
| 9 | Queued steering revocation | Planned | Refuse only revoked queued messages, keep session alive | 5, 7 |
| 10 | Session-scoped model fallback | Planned | Permitted-only `?session_id=` fallback with loop prevention | 5, 7, 8 |
| 11 | Role API write, contradictions & cutover | Planned | Open rule writes (**first limit point**), forbid `backend_root` `Deny`, `replaceBackendEntries` cutover, backend contradictions | 5–10 |
| 12 | Access Explain for backends & accounts | Planned | Multi-role, group, and session allow/deny, custom-endpoint, and sandbox explanation | 5 |
| 13 | Role Editor UI | Planned | Checkboxes, `Deny`, per-account `Set up`, multi-role guidance, `replaceBackendEntries: true` cutover | 11 |
| 14 | Non-Admin setup UI & Settings pointer | Planned | Open setup to `Set up` holders, "Usable by", one-line Admin pointer to `Default users` | 2, 6, 8, 13 |
| 15 | Codex OAuth account check *(after Role Editor)* | Planned | 4-state fingerprint binding, enable single-account Codex `Allow`, add stale-Codex Access Explain reason | 5, 7, 11, 12, 13 |
| 16 | Antigravity re-login prompt *(after Role Editor)* | Planned | Same/Different choice on code submit clearing individual `Allow` | 6, 14 |

## 9. Roadmap (#2857) and P11

This builds on Phase 1 (#2894: P1/P2 roles, no-role-on-invite) and Phase 2 (#3008, merged P2 Deny/Contradictions, P10 audit and Access Explain, P6 agent permissions and Linux sandbox #3040, plus merged teammate steering #3045). Under roadmap #2857's **P11 (per-user model accounts and usage/cost)**, this delivers **shared-installation backend setup delegation, per-account access control, and private-account hiding**. Per-user cost attribution, user-owned accounts (BYO), multi-account Codex pools, and non-Admin Codex/Antigravity sandboxes remain for later work.
