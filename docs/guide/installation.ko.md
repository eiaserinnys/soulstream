# 설치 안내

[English](installation.md) | **한국어** | [日本語](installation.ja.md) | [简体中文](installation.zh-Hans.md)

Linux 한 줄 설치와 업데이트, Tailscale Serve, 제거를 비롯해 Windows 전체 설치와 워커 설치, 소스에서 Soulstream 전체를 실행하는 방법을 설명합니다.

<a id="installer-language"></a>
## 설치 언어

처음 설치할 때는 `--lang <language>`를 `install.sh`에 넘기거나 Windows 전체 설치기의 `-Lang <language>`로 언어를 지정할 수 있습니다. 언어 코드는 `ko`, `en`, `ja`, `zh-Hans`입니다. atom 시드 상태에 저장된 언어가 있으면 그 언어를 씁니다. 다른 언어를 지정하면 설치를 중단합니다.

저장하거나 지정한 언어가 없으면 Windows 전체 설치기는 `Get-UICulture`로 Windows 표시 언어를 읽어 언어 선택기에 `--ui-culture`로 넘깁니다. macOS와 Linux의 셸 설치기는 `LC_ALL`, `LC_MESSAGES`, `LANG` 순으로 처음 값이 있는 변수를 사용합니다.

- 한국어 로케일은 `ko`, 일본어 로케일은 `ja`를 선택합니다.
- `zh`, `zh-CN`, `zh-SG`, `zh-Hans` 등 중국어 로케일은 `zh-Hans`를 선택합니다. 중국어 번체 로케일 `zh-TW`, `zh-HK`, `zh-MO`, `zh-Hant`는 `en`을 선택합니다.
- 그 밖의 로케일과 빈 값은 `en`을 선택합니다. 감지한 언어의 번역이 미완성이면 `en`, 그다음 `ko`를 사용합니다.

대화형 터미널에서 언어를 감지하고 선택할 수 있는 언어가 두 개 이상이면 설치기가 언어를 묻습니다. Enter를 누르면 감지된 언어 또는 대체 언어를 사용합니다. 비대화형 실행에서는 이 기본값을 바로 적용합니다.

설치 후 **설정 → 화면과 읽기 → 언어**에서 대시보드 표시 언어를 바꾸세요. 이 설정은 계정에 저장됩니다. atom의 기본 지침과 스킬은 설치 당시 언어로 남습니다.

<a id="connecting-atom"></a>
## Atom 연결

Linux 또는 Windows 전체 설치를 처음 실행할 때 Atom이 관리자 키를 지원하면 설치 프로그램이 Soulstream에 Atom을 연결합니다. Soulstream은 관리자 키를 데이터베이스에 저장하며 자동 동기화는 꺼져 있습니다. Soulstream 관리자는 **설정 → Atom**에서 폴더를 연결하고 동기화를 실행하거나 **연결 해제**를 선택할 수 있습니다. 업데이트는 기존 연결을 유지합니다. 연결하지 않은 채 업데이트했다면 **설정 → Atom**에서 연결할 수 있습니다.

<a id="linux-one-line-installer"></a>
## Linux 한 줄 설치

새 Debian 13 (`x86_64`) 서버에서 `root`로 설치기를 실행하세요. 2 vCPU, RAM 4 GB, 디스크 40 GB 이상을 권장합니다. 설치기는 RAM 3.5 GiB와 `/`의 여유 공간 20 GB 이상을 확인합니다.

```bash
bash -c 'set -euo pipefail; (command -v curl >/dev/null 2>&1 && test -f /etc/ssl/certs/ca-certificates.crt) || (apt-get update && apt-get install -y curl ca-certificates); tmp=$(mktemp); trap "rm -f \"$tmp\"" EXIT; curl -fsSL https://raw.githubusercontent.com/eiaserinnys/soulstream/beta/install/install.sh -o "$tmp"; bash "$tmp"'
```

`--backends`에는 `claude`, `codex`, `antigravity` 중 사용할 백엔드를 쉼표로 구분해 적습니다 (기본값은 `claude,codex,antigravity`). 기본 영구 세션의 에이전트는 기본 에이전트 세트의 PAS 에이전트인 서소영 (PAS) (`seosoyoung-pas`)입니다. `--ref`와 `--atom-ref`를 생략하면 Soulstream과 atom 모두 검증된 `origin/beta` 브랜치에서 설치합니다. 최신 개발 커밋을 쓰려면 `beta` 대신 `main`에서 `install.sh`를 내려받고 `--ref main --atom-ref main`을 함께 넘기세요. Soulstream은 `--ref <ref>`, atom은 `--atom-ref <ref>`로 브랜치, 태그, 커밋을 고정할 수도 있습니다.

Linux 설치 시 기본적으로 Antigravity CLI를 내려받습니다. 대시보드에서 동의 문구를 입력해 약관에 동의할 때까지 Antigravity는 꺼져 있습니다.

`--worker-port <port>` (1024~65534, 기본값 `4205`)는 워커가 로컬에서 연결을 받는 포트를 바꿉니다. MCP 포트는 바로 다음 번호 (`4206`이 기본값)입니다. WSL 등 같은 컴퓨터의 다른 Soulstream 워커가 `4205`를 이미 쓰고 있다면 이 옵션을 사용하세요. 이 옵션을 생략하고 다시 실행하면 이전 설치의 포트를 유지합니다.

`--public-url <url>`과 `--atom-public-url <url>`은 브라우저에서 대시보드와 atom을 여는 주소를 설정합니다. 이 주소는 **설정 → 런타임 설정 → 인증 경계**의 **Soulstream 공개 URL**과 **설정 → 런타임 설정 → Atom**의 **공개 URL**입니다. 비밀번호 모드에서만 쓸 수 있으며 `--tailscale`과 함께 쓸 수 없습니다. 기본 주소 `http://127.0.0.1:5200`과 `http://127.0.0.1:4200` 대신 다른 로컬 포트를 사용하는 SSH 터널이나 직접 설정한 리버스 프록시로 접속할 때 사용하세요. 주소는 `http://127.0.0.1:15200`처럼 경로가 없는 `http://` 또는 `https://` 오리진이어야 합니다. 비밀번호 모드에서 다시 실행하면 대시보드에서 바꾼 값을 포함해 런타임 설정에 저장된 주소를 유지합니다. Tailscale 모드에서는 실행할 때마다 현재 tailnet 이름으로 주소를 다시 씁니다. 저장한 값은 서비스를 다시 시작하면 적용됩니다.

Soulstream 대시보드와 atom은 관리자 비밀번호를 함께 씁니다.

- 새 대화형 설치에서 `stdin`이 터미널이고 `/dev/tty`를 열 수 있으면, 패키지를 설치하기 전에 관리자 비밀번호를 두 번 묻습니다. 첫 입력에서 Enter를 누르면 24자리 16진수 비밀번호를 무작위로 생성하고 설치가 끝날 때 터미널에 한 번 표시합니다. `/var/log/soulstream-install.log`에는 기록하지 않습니다.
- `--admin-password-file <path>`는 새 설치와 업데이트 모두에서 입력을 묻지 않고 한 줄짜리 파일에서 관리자 비밀번호를 읽습니다. `ps`에 비밀번호가 나타나지 않도록 명령줄에서는 값 대신 파일 경로를 받습니다.
- `--set-admin-password`는 기존 비밀번호가 있어도 `/dev/tty`에서 새 관리자 비밀번호를 묻습니다. Enter를 누르면 새 비밀번호를 생성합니다.
- 비밀번호 옵션이 없고 `stdin`이 터미널이 아니거나 `/dev/tty`를 열 수 없으면, 새 설치는 멈추지 않고 비밀번호를 생성해 `/home/soulstream/soulstream/.admin-password` (`0600`)에 저장합니다. 마지막에 `sudo cat` 명령을 표시합니다. 가상 터미널을 상속하는 무인 실행에서는 `</dev/null`을 붙여 입력을 건너뛰세요.
- 비밀번호는 인쇄 가능한 ASCII 문자 8~128개를 한 줄에 적습니다. 앞뒤 공백과 `#`, `\`, `'`, `"`, `` ` ``은 쓸 수 없습니다. 내부 공백과 나머지 ASCII 기호 (`$`, `!`, `@`, `%`, `^`, `&`, `*`, `=`, `;`, `:` 등)는 Soulstream과 atom에 그대로 저장됩니다.

설치기는 한 서버에 다음 항목을 설정합니다.

- Soulstream 대시보드, 오케스트레이터, 워커.
- 지침과 스킬을 저장하는 지식 트리 atom (`/home/soulstream/atom`, 루프백 포트 `4200`)과 전용 PostgreSQL 데이터베이스, API 키.
- atom의 기본 지침과 스킬.
- 선택한 백엔드별 기본 에이전트 (`claude-default`, `codex-default`, `antigravity-default`). 대시보드 설정에서 고칠 수 있는 중앙 에이전트 프로필로 만듭니다. 다시 실행해도 이미 있는 프로필은 그대로 두고, 오래된 로컬 프로필 파일이 있든 없든 없는 프로필만 중앙에 만듭니다. 이에 더해 기본 지침과 한 벌인 기본 에이전트 세트도 만듭니다. 목록과 조건은 [Default agents created by the installers](configuration.md#default-agents-created-by-the-installers) 절을 보세요.
- 설치 시 활성화하고 시작하는 systemd 서비스 세 개 (`soulstream-atom.service`, `soulstream-orch.service`, `soulstream-worker.service`).

설치기는 필요한 패키지를 설치하고 `soulstream` 사용자를 만듭니다. Node.js와 선택한 CLI, PostgreSQL을 준비하고 Soulstream과 atom 저장소를 복제합니다. atom을 빌드하고 시작한 뒤 API 키를 발급하고 기본 지침을 불러옵니다. 이어서 Soulstream을 설정하고 빌드해 스키마를 초기화하고 systemd로 시작합니다. 로컬 작업 폴더를 만들고 서비스 연결과 인증을 확인합니다. 로그는 `/var/log/soulstream-install.log`에 있습니다.

기본 지침은 처음 설치할 때 atom 트리가 비어 있으면 한 번만 불러옵니다. 다시 설치하거나 업데이트해도 atom에서 편집한 지침은 보존되며 기존 설치에 새 기본 항목이 추가되지 않습니다. `Atom instructions:` 아래에 나오는 경고는 다음 뜻입니다.

- 기존 atom 트리가 있어 기본 지침을 불러오지 않았습니다.
- 생성 뒤 내용이 바뀐 시드 카드를 보존했습니다.
- 설정에서 참조하는 노드 (예를 들어 스킬 카탈로그)가 atom에서 삭제되어 연결을 비웠습니다.
- `config/.atom-seed-map.json`의 항목이 올바른 UUID가 아니어서 무시했습니다 (`atom seed map: ignored invalid value`).

설치가 끝나기 전에 모델 프리셋 상태를 새로 고칩니다. 최대 6회 시도하며 요청당 60초, 재시도 간격은 10초입니다. 새로 고침에 실패해도 설치는 계속됩니다.

설치 후 대시보드에서 **설정 → AI 연결과 사용량**을 열면 서버 명령 없이 Claude, Codex, Antigravity를 연결할 수 있습니다. 해당 노드의 모델 프리셋은 바로 갱신됩니다.

- **Claude**는 설치기가 활성화한 계정 풀을 사용합니다. 계정이 0개여도 됩니다. Claude 행을 펼치고 **계정 추가**를 누르세요. 풀 저장소가 아직 없으면 워커가 시작할 때마다 기존 `~/.claude/.credentials.json`을 가져오려고 시도하며, 계정 확인에 실패하면 건너뜁니다.
- **Codex**는 기기 코드 인증을 사용합니다. 대시보드가 표시하는 URL을 열고 일회용 코드를 입력하세요. 기기 코드 인증이 꺼졌다고 표시되면 ChatGPT 설정의 보안에서 켠 뒤 다시 시도하세요.
- **Antigravity**는 Google 인증을 사용합니다. 대시보드가 표시하는 URL을 열고 받은 코드를 대시보드에 붙여넣으세요.

대시보드를 쓸 수 없다면 SSH로 로그인하세요. Codex는 `sudo -Hu soulstream /usr/local/bin/codex login --device-auth`를 실행합니다. Antigravity는 `soulstream` 사용자로 `~/.local/bin/agy`를 실행하고 `/exit`로 종료합니다. SSH 로그인 후 5분 이내에 프리셋이 갱신됩니다. 설치가 끝나면 수동 갱신 명령도 표시됩니다. Claude는 SSH 로그인 절차를 제공하지 않습니다.

기본 비밀번호 모드에서 두 서비스는 `127.0.0.1`에서만 연결을 받습니다. SSH로 두 포트를 전달해 로컬에서 대시보드와 atom을 여세요.

```bash
ssh -L 127.0.0.1:5200:127.0.0.1:5200 -L 127.0.0.1:4200:127.0.0.1:4200 <user>@<server>
```

로컬 컴퓨터에서 포트 5200이나 4200을 이미 사용 중이면 다른 로컬 포트로 터널을 여세요 (예를 들어 `-L 127.0.0.1:15200:127.0.0.1:5200 -L 127.0.0.1:14200:127.0.0.1:4200`). 설치 명령을 `--public-url http://127.0.0.1:15200 --atom-public-url http://127.0.0.1:14200`을 붙여 다시 실행하세요.

Soulstream은 `http://127.0.0.1:5200`, atom은 `http://127.0.0.1:4200`에서 같은 관리자 비밀번호로 엽니다. 설치 중 입력했거나 터미널에 한 번 표시된 생성 비밀번호를 쓰세요. 비대화형으로 설치했거나 나중에 비밀번호를 확인하려면 서버에서 `sudo cat /home/soulstream/soulstream/.admin-password`를 실행하세요. 대시보드 도구 모음의 **atom 열기**를 누르면 **설정 → 런타임 설정 → Atom**의 **공개 URL**로 새 탭에서 atom이 열립니다.

새 브라우저에서는 대시보드가 기본적으로 영구 비서 세션 화면 (`/persistent`)을 엽니다. **설정 → 화면과 읽기**에서 바꿀 수 있습니다. 설치기가 **설정 → 런타임 설정 → 오케스트레이터**에서 **영구 세션 부트스트랩**을 켜므로 첫 코딩 에이전트를 연결하면 대시보드가 기본 에이전트 세트의 PAS 에이전트인 서소영 (PAS) (`seosoyoung-pas`)로 기본 영구 세션을 하나 만들어 엽니다.

<a id="updating"></a>
### 업데이트

같은 한 줄 명령을 다시 실행하세요. `--ref` 또는 `--atom-ref`를 지정하지 않으면 두 저장소 모두 검증된 채널의 최신 `origin/beta` 커밋으로 이동합니다. `--backends`를 생략하면 저장된 백엔드 목록을 유지합니다. 기존 설치에 atom이 없으면 같은 명령으로 추가합니다.

설치기는 서비스를 멈추기 전에 두 저장소를 확인합니다. 커밋하지 않은 변경, Git 저장소가 아닌 디렉터리, 찾을 수 없는 리비전, `origin`에 없는 로컬 커밋, atom 지원 전 Soulstream 리비전, 업데이트 대상의 조상이 아닌 현재 `HEAD` (`beta`보다 앞선 `main` 설치 포함), 또는 대상 리비전의 `install/install.sh`와 다른 실행 중 설치기를 발견하면 서비스를 멈추기 전에 중단합니다. 기존 설치에서는 조상 관계 검사 두 건과 설치기 비교를 패키지, Node.js, CLI를 바꾸기 전에 수행합니다. `main`에서 설치한 서버는 `beta`가 따라잡을 때까지 `main`의 설치기와 `--ref main --atom-ref main`을 계속 사용하세요. 이 두 검사는 `--ref` 또는 `--atom-ref`를 넘기지 않을 때만 적용합니다. 추적되지 않은 설치 파일 (설정과 `.env`)은 업데이트를 막지 않습니다.

업데이트는 비밀값, 기존 관리자 비밀번호 (입력을 묻지 않고 런타임 설정의 **대시보드 관리자 비밀번호**를 먼저 읽고, 그 값이 비어 있으면 `/home/soulstream/soulstream/.admin-password`를 읽음), 두 데이터베이스 (`soulstream`과 `atom`), 기존 작업 공간, 설치기가 관리하지 않는 `.env` 항목과 편집한 설정 파일을 보존합니다. 관리 대상이라도 편집한 파일은 그대로 두고 새 기본본을 옆에 `<file>.installer-new`로 씁니다. 이 파일은 설치가 끝날 때 `Configuration:` 아래에 표시됩니다 ([관리 대상 설정 파일](configuration.md#files-the-linux-installer-manages)).

검사를 통과하면 `soulstream-worker`, `soulstream-orch`, `soulstream-atom`을 멈춘 뒤 소스를 체크아웃하고 빌드와 마이그레이션을 거쳐 다시 시작합니다. 마지막에 두 저장소의 이전 리비전과 새 리비전을 표시합니다. 서비스가 멈춘 뒤 실패하면 세 서비스는 멈춘 상태로 남고 `/home/soulstream/soulstream/.local/install-state.json`에 실패 단계와 리비전을 기록합니다. 원인을 고친 뒤 다시 실행하세요. 체크아웃 리비전과 데이터베이스는 직접 복구해야 합니다. 추가만 하는 변경이 아닌 경우 스키마를 바꾸기 전에 `soulstream`을 덤프하고, 비어 있지 않은 `atom` 데이터베이스는 마이그레이션마다 미리 덤프합니다. 덤프는 `/home/soulstream/soulstream/.local/backups/`에 저장합니다 (권한 `0600`, 데이터베이스별 최근 3개). 실패한 업데이트를 다시 실행하는 동안에는 해당 업데이트의 첫 `atom` 백업을 유지합니다. 실패 출력과 `install-state.json` (`backups`)에서 백업 경로와 복원 명령을 확인할 수 있습니다. 새 리비전을 포기할 때만 복원하세요. 서비스를 멈춘 채로 호환 리비전을 체크아웃하고 `root` 셸에서 빈 데이터베이스에 복원하세요.

<a id="changing-the-administrator-password"></a>
### 관리자 비밀번호 변경

Soulstream 대시보드와 atom이 함께 쓰는 관리자 비밀번호를 바꾸고 `/home/soulstream/soulstream/.admin-password`도 맞추려면 대화형 SSH 세션에서 같은 한 줄 설치 명령에 `--set-admin-password`를 붙여 다시 실행하세요. 비대화형으로 바꾸려면 `--admin-password-file <path>`를 사용하세요. `--backends`를 생략하면 기존 백엔드 설정이 유지됩니다. Tailscale 모드라면 `--tailscale`을 포함하세요.

```bash
bash -c 'set -euo pipefail; tmp=$(mktemp); trap "rm -f \"$tmp\"" EXIT; curl -fsSL https://raw.githubusercontent.com/eiaserinnys/soulstream/beta/install/install.sh -o "$tmp"; bash "$tmp" --set-admin-password'
```

root 소유의 `0600` 파일로 비대화형 변경을 실행하는 명령입니다.

```bash
bash -c 'set -euo pipefail; tmp=$(mktemp); trap "rm -f \"$tmp\"" EXIT; curl -fsSL https://raw.githubusercontent.com/eiaserinnys/soulstream/beta/install/install.sh -o "$tmp"; bash "$tmp" --admin-password-file /root/.soulstream-pass'
```

`--ref`와 `--atom-ref`를 지정하지 않으면 이 명령은 서버를 `beta` 채널의 최신 검증 버전으로도 업데이트합니다. 새 비밀번호는 대시보드와 atom에 즉시 적용됩니다. 설치기는 서비스를 멈추기 전에 새 비밀번호를 확인합니다. 서비스를 멈춘 뒤에는 `/home/soulstream/soulstream/.admin-password`에 먼저 쓰고, `/home/soulstream/atom/.env`를 갱신한 뒤 `soulstream-atom`을 다시 시작해 atom 시드 접근을 확인합니다. 비밀번호 모드에서는 **대시보드 관리자 비밀번호** 런타임 설정을 갱신하고 `soulstream-orch`를 다시 시작한 뒤 대시보드 로그인을 확인합니다. 이후 단계에서 실패하면 설치기를 다시 실행하세요. `.admin-password`의 새 비밀번호로 남은 파일을 맞춥니다. **설정 → 런타임 설정 → 인증 경계**에서 **대시보드 관리자 비밀번호**를 바꾸고 `soulstream-orch`를 다시 시작하면 대시보드 비밀번호만 바뀝니다. 다음에 설치기를 돌리면 그 값이 `.admin-password`와 atom에도 적용됩니다. atom의 비밀번호 파일을 손으로 고치지 마세요.

<a id="tailscale-serve"></a>
### Tailscale Serve

허용된 Tailscale 계정으로 Soulstream에 비밀번호 없이 접속하려면 설치 명령에 `--tailscale`을 추가하세요. tailnet에서 MagicDNS와 HTTPS를 켜세요. 로그인 URL이 표시되면 10분 이내에 승인하세요. 이미 연결된 기기는 이 단계를 건너뜁니다.

```bash
bash -c 'set -euo pipefail; tmp=$(mktemp); trap "rm -f \"$tmp\"" EXIT; curl -fsSL https://raw.githubusercontent.com/eiaserinnys/soulstream/beta/install/install.sh -o "$tmp"; bash "$tmp" --tailscale --tailscale-user owner@example.com'
```

`bash install/install.sh`처럼 로컬 파일을 실행한다면 `--ref`와 `--atom-ref`도 넘기세요. 생략하면 로컬 파일이 `origin/beta`의 `install/install.sh`와 다를 때 설치가 중단됩니다.

개인 기기는 `--tailscale-user`를 생략하면 그 기기의 계정을 사용합니다. 태그가 붙은 기기에는 옵션을 지정해야 합니다. 인증 키를 쓰려면 파일에 저장하고 `--tailscale-auth-key-file <path>`로 넘겨 프로세스 인자에 키가 나타나지 않게 하세요. 설치가 끝나면 허용된 계정으로 로그인한 tailnet 기기에서 표시된 HTTPS URL을 여세요. 서버의 로컬 프로세스는 신원 헤더를 위조할 수 있으므로 해당 호스트에는 신뢰할 수 있는 프로세스만 실행하세요.

atom은 같은 호스트의 `:8443` (`https://<MagicDNS-name>:8443`)에서 열립니다. 설치할 때 설정한 관리자 비밀번호로 로그인하세요. 비밀번호는 `/home/soulstream/soulstream/.admin-password`에 저장되며 `sudo cat`으로 읽을 수 있습니다.

비밀번호 모드로 돌아가려면 `--tailscale`을 빼고 다시 실행하세요. Serve 연결을 제거하고 기기의 연결도 끊으려면 `tailscale serve reset && tailscale logout`을 실행하세요.

<a id="uninstalling"></a>
### 제거

Soulstream을 설치한 전용 서버에서 `root`로 제거기를 실행하세요.

```bash
bash -c 'set -euo pipefail; tmp=$(mktemp); trap "rm -f \"$tmp\"" EXIT; curl -fsSL https://raw.githubusercontent.com/eiaserinnys/soulstream/beta/install/uninstall.sh -o "$tmp"; bash "$tmp"'
```

비대화형으로 실행하려면 안쪽 명령에 `--yes`를 넘기세요.

```bash
bash -c 'set -euo pipefail; tmp=$(mktemp); trap "rm -f \"$tmp\"" EXIT; curl -fsSL https://raw.githubusercontent.com/eiaserinnys/soulstream/beta/install/uninstall.sh -o "$tmp"; bash "$tmp" --yes'
```

제거기는 변경을 시작하기 전에 서버를 살펴보고 찾은 항목을 출력한 뒤 `/dev/tty`에서 한 번 확인을 요청합니다. 대화형 터미널이 없고 `--yes`도 없으면 변경 없이 종료합니다. 제거가 끝난 뒤 다시 실행하면 `Nothing to uninstall.`을 표시하고 `0`으로 종료합니다.

데이터 사본이 필요하면 두 데이터베이스를 내보내고 작업 공간을 `/home/soulstream` 바깥에 보관한 뒤 제거하세요.

```bash
sudo -u postgres pg_dump -Fc soulstream > /root/soulstream.pgdump && sudo -u postgres pg_dump -Fc atom > /root/atom.pgdump && tar -czf /root/soulstream-workspace.tar.gz -C /home/soulstream workspace
```

Linux 설치기는 전용 서버를 대상으로 합니다. 제거를 확인하면 다음 이름의 Soulstream 리소스를 삭제합니다.

- `soulstream-worker.service`, `soulstream-orch.service`, `soulstream-atom.service`, 남은 `soulstream` 프로세스와 `soulstream` 사용자의 crontab.
- PostgreSQL의 `soulstream`과 `atom` 데이터베이스 (세션 기록, 폴더, 카드, 페이지, atom 문서). 다른 데이터베이스에 이 역할에 의존하는 객체가 없으면 `soulstream` PostgreSQL 역할도 삭제합니다.
- `soulstream` 시스템 사용자와 `/home/soulstream` 전체 (작업 파일, Git 워크트리, `/home/soulstream/soulstream/.local/backups`의 자동 데이터베이스 백업, 관리자 비밀번호, 사용자별 CLI와 저장된 Claude, Codex, Antigravity 로그인 정보).
- 설치 로그 `/var/log/soulstream-install.log`.

Tailscale이 설치되어 있으면 `tailscale serve status --json`으로 상태를 확인합니다. HTTPS 포트 `443`과 `8443`의 `/` 경로가 각각 Soulstream (`http://127.0.0.1:5200`)과 atom (`http://127.0.0.1:4200`)으로 연결될 때만 해당 경로를 끄고 Serve 상태를 다시 확인합니다. 다른 경로와 포트는 유지합니다.

`/usr/local`의 전역 도구 중 `@openai/codex`, Corepack 실행 래퍼 (`pnpm`, `pnpx`, `yarn`, `yarnpkg`), Node.js는 `/etc/soulstream/install-receipt.json`에 설치기가 추가한 것으로 기록되어 있을 때만 제거합니다. Node.js와 Corepack 래퍼는 `/usr/local/bin/node --version`이 기록된 버전과 일치하고 `/usr/local/lib/node_modules`에 다른 전역 npm 패키지가 없을 때만 제거합니다. 조건을 충족하지 않으면 그대로 두고 마지막에 표시합니다. 모든 단계가 성공하면 `/etc/soulstream/install-receipt.json`도 지웁니다.

제거기는 운영체제의 `apt` 패키지 (`postgresql-17`, `git`, `tmux` 등), 설치 전부터 있었거나 설치 기록이 없는 도구, Tailscale 패키지와 기기 로그인을 남깁니다. 서버를 tailnet에서도 끊으려면 `tailscale logout`을 실행하세요.

Soulstream 서비스를 멈추지 못하거나 멈췄는지 확인할 수 없으면 프로세스, 데이터베이스, `/usr/local` 도구, `soulstream` 사용자와 `/home/soulstream` 제거를 건너뛰고 실패를 보고합니다. 남은 `soulstream` 프로세스가 종료하지 않으면 사용자와 `/home/soulstream` 제거를 건너뜁니다. 한 단계가 실패해도 독립적인 단계는 계속 실행합니다. 마지막에 실패 항목을 표시하고 `/etc/soulstream/install-receipt.json`을 남긴 뒤 종료 코드 `1`을 반환합니다. 앞서 `/usr/local` 제거가 실패했다면 `/usr/local/bin/node`도 남깁니다. 원인을 고치고 명령을 다시 실행해 정리를 마치세요.

<a id="security-and-permissions"></a>
## 보안 및 권한

Linux 설치기는 서버에서 매번 허락을 묻지 않고 파일을 편집하고 명령을 실행하는 코딩 에이전트를 설정합니다. 설치하기 전에 이 절을 읽으세요.

<a id="accounts-and-network-access"></a>
### 계정 및 네트워크 접근

- 세 서비스는 `root` 대신 `soulstream` 사용자로 실행됩니다.
- 오케스트레이터 (포트 `5200`), 워커 (`4205`), atom (`4200`)은 `127.0.0.1`에서만 연결을 받습니다. 설치기는 방화벽을 설정하지 않으므로 서버의 다른 서비스에는 직접 설정한 네트워크 규칙이 적용됩니다.
- 기본 비밀번호 모드에서는 대시보드와 atom이 공용 관리자 비밀번호를 요구합니다. 워커의 MCP 엔드포인트는 `Authorization: Bearer` 토큰을 요구합니다. 설치기는 **설정 → 런타임 설정 → 노드 기본값**에서 **MCP 인증 필수**를 켭니다.
- `soulstream` 사용자는 그룹 옵션 없이 `useradd -m -d /home/soulstream -s /bin/bash soulstream`으로 만듭니다. 설치기는 `sudo` 그룹에 이 사용자를 추가하거나 sudoers 항목을 쓰지 않습니다.
- `/root/.ssh/authorized_keys`가 있고 `soulstream` 사용자에게 `authorized_keys`가 없으면 설치기는 그 파일을 `/home/soulstream/.ssh/authorized_keys`로 복사합니다. `root`로 로그인할 수 있는 모든 키로 `soulstream`에도 로그인할 수 있게 됩니다.

<a id="what-agents-can-do"></a>
### 에이전트가 할 수 있는 일

설치된 워커는 **설정 → 런타임 설정**의 로컬 노드에서 **세션 격리 모드**가 `off`이므로 세션이 격리 없이 실행됩니다. 이 안내서는 격리를 켜는 방법을 다루지 않습니다. 다음 설정에서는 백엔드마다 승인 요청 없이 실행됩니다.

- **Claude**의 권한 모드 기본값은 `bypassPermissions`이며 SDK 옵션 `allowDangerouslySkipPermissions`가 설정됩니다. 에이전트 프로필에서 `claude_permission_mode`로 바꿀 수 있습니다. 설치기는 이 값을 정하지 않습니다.
- **Codex**는 앱 서버 어댑터로 실행됩니다. 스레드는 `approvalPolicy: "never"`와 `sandbox: "danger-full-access"`로 시작하고 턴은 `sandboxPolicy: { type: "dangerFullAccess" }`를 사용합니다.
- **Antigravity**의 `agy`는 `--dangerously-skip-permissions`로 시작합니다.

에이전트는 `soulstream` 계정으로 접근할 수 있는 곳에서 파일을 편집하고 명령을 실행합니다. 설치기가 서비스에 만든 파일은 `soulstream` 소유이므로 에이전트가 읽을 수 있습니다. `0600` 권한은 다른 사용자의 접근을 차단합니다.

- `/home/soulstream/soulstream/.env.orch`와 `.env.soul-server-ts` (`0600`)에는 데이터베이스 비밀번호와 서비스 bearer 토큰, 설치기가 만든 워커의 로컬 MCP 인가 값이 있습니다. JWT 비밀값과 관리자 비밀번호를 비롯한 다른 비밀값은 PostgreSQL의 중앙 런타임 설정에 있습니다.
- `/home/soulstream/atom/.env` (`0600`)에는 atom 데이터베이스 URL, JWT 비밀값과 관리자 비밀번호가 있습니다.
- `/home/soulstream/soulstream/.admin-password`와 `.atom-api-key` (`0600`).
- `/home/soulstream/soulstream/.local/backups/` (디렉터리 `0700`, 덤프 `0600`)의 업데이트 백업에는 세션 기록, 카드, atom 문서가 들어 있습니다.
- `/home/soulstream` 아래에 저장된 Claude, Codex, Antigravity 로그인 정보.

다른 데이터가 없는 전용 서버 또는 VM에 설치하고, 에이전트에게 줄 수 있는 인증 정보만 이 서버에 두세요.

<a id="requirements"></a>
## 요구 사항

- **Node.js** 24 이상 (`>=24`).
- **pnpm** `10.32.1` (`corepack enable`로 관리).
- **PostgreSQL**은 `orch-server-ts`의 원본 데이터 저장에 필요합니다. 실행 워커 (`soul-server-ts`)는 PostgreSQL에 연결하지 않습니다.
- **Python** 3.11 이상 (Windows 워커 설치기가 확인).

<a id="windows-full-installer"></a>
## Windows 전체 설치

PowerShell 설치기 ([`install/install-windows.ps1`](../../install/install-windows.ps1))는 오케스트레이터, 로컬 워커, atom, 대시보드를 Windows 컴퓨터 한 대에 직접 설치합니다. Docker와 WSL 없이 실행할 수 있습니다. x64의 Windows 10 또는 11에서 PowerShell을 관리자 권한으로 여세요. Windows PowerShell 5.1과 PowerShell 7 모두 실행 정책에 상관없이 사용할 수 있습니다. 여유 RAM 약 4 GB, 디스크 약 10 GB를 확보하세요.

```powershell
irm https://raw.githubusercontent.com/eiaserinnys/soulstream/beta/install/install-windows.ps1 | iex
```

옵션을 넘기려면 스크립트 블록으로 실행하세요.

```powershell
& ([scriptblock]::Create((irm 'https://raw.githubusercontent.com/eiaserinnys/soulstream/beta/install/install-windows.ps1'))) -WorkerPort 4305
```

`-Ref`와 `-AtomRef`를 생략하면 Soulstream과 atom 모두 검증된 `origin/beta` 브랜치에서 설치합니다. 최신 개발 커밋을 쓰려면 `-Ref main -AtomRef main`을 함께 넘기세요.

| 매개변수 | 기본값 | 설명 |
| --- | --- | --- |
| `-InstallRoot` | `%LOCALAPPDATA%\SoulstreamServer` | 설치 폴더. 비어 있지 않고 이 설치기가 만든 폴더도 아니면 설치를 중단합니다 |
| `-WorkerPort` | `4205` | 워커 포트. 내부 MCP 포트는 바로 다음 번호입니다 |
| `-Backends` | `claude,codex` | 설정할 코딩 에이전트. Windows는 Antigravity를 지원하지 않습니다 |
| `-PublicUrl`, `-AtomPublicUrl` | `http://127.0.0.1:5200`, `http://127.0.0.1:4200` | 리버스 프록시처럼 기본 주소와 다른 곳에서 대시보드와 atom을 열 때 쓸 주소입니다. 각각 경로 없는 `http://` 또는 `https://` 오리진을 지정하세요. 서버는 계속 `5200`과 `4200`에서 연결을 받습니다 |
| `-Ref`, `-AtomRef` | `beta` | Soulstream과 atom의 브랜치, 태그 또는 커밋 |
| `-PostgresPassword` | 없음 | PostgreSQL 17의 슈퍼유저 비밀번호. 기존 서비스가 있으면 이 값으로 로그인합니다. 설치기가 PostgreSQL을 직접 설치할 때는 이 값으로 설정합니다(한 줄의 인쇄 가능한 ASCII만 가능하며, 다른 값이면 설치를 시작하기 전에 멈춥니다). 없으면 무작위 비밀번호를 만듭니다 |
| `-AdminPasswordFile` | 없음 | 관리자 비밀번호가 든 한 줄짜리 파일. 생략하면 비밀번호를 생성합니다 |
| `-Lang` | 저장하거나 감지한 언어 | 전체 설치에 사용할 [설치 언어](#installer-language) |
| `-NonInteractive` | 꺼짐 | 입력을 묻지 않습니다 |

설치 항목은 다음과 같습니다.

- `winget`으로 설치하는 누락 도구. Node.js 24 이상 26 미만(없으면 Node.js 24 설치), Git, Python 3.11 이상, pnpm `10.32.1`입니다.
- PostgreSQL 17. 기존 `postgresql-x64-17` 서비스가 있으면 사용하고 자동 시작을 설정합니다. 없으면 `localhost`에서만 연결을 받도록 설치하고 슈퍼유저 비밀번호를 `<InstallRoot>\.postgres-superuser-password`에 저장합니다. 비밀번호는 `winget` 명령줄이 아니라 임시 파일로 PostgreSQL 설치기에 전달하며, `<InstallRoot>\logs`의 설치기 로그 사본에서는 가립니다. `-PostgresPassword` 없이 기존 설치를 다시 설치하면 이 파일, 그다음 `%USERPROFILE%\.soulstream-postgres-superuser-password`(아래 제거 참고) 순으로 비밀번호를 읽습니다.
- `soulstream`과 `atom` 데이터베이스 및 `soulstream` 역할.
- `<InstallRoot>\soulstream`과 `<InstallRoot>\atom`에 소스에서 빌드한 Soulstream과 atom. 에이전트 작업 공간은 `<InstallRoot>\workspace`입니다.
- 선택했고 아직 설치하지 않은 Claude Code CLI (공식 Windows 설치기)와 Codex CLI (`npm install -g @openai/codex`). 기존 CLI와 사용자 폴더 설정은 보존합니다. Claude 설치기는 `claude.exe`를 `%USERPROFILE%\.local\bin`에 두며 `PATH`에 추가하지 않습니다. 워커는 해당 위치에서 찾고 사용자 `PATH`는 그대로입니다. 선택한 CLI가 여전히 없으면 설치를 중단하고 CLI 설치 방법이나 `-Backends`에서 제외하는 방법을 표시합니다.
- `<InstallRoot>\venv`의 [Haniel](https://github.com/eiaserinnys/haniel). atom (`4200`), 오케스트레이터 (`5200`), 워커를 세 서비스로 실행합니다. 모두 `127.0.0.1`에서만 연결을 받습니다. 포트가 이미 사용 중이면 사용 중인 프로그램을 표시하고 중단합니다.

설치가 끝나면 `http://127.0.0.1:5200`을 열고 관리자 비밀번호로 로그인하세요. 비밀번호는 화면에 표시하지 않고, 설치기가 저장 파일 `<InstallRoot>\soulstream\.admin-password`의 경로를 알려 줍니다. atom은 같은 비밀번호로 `http://127.0.0.1:4200`에서 열립니다. atom 대시보드 빌드가 실패하면 atom API는 계속 동작하고 Soulstream 대시보드는 atom 링크를 숨깁니다. 설치기는 이 사실을 Notes에 표시합니다.

Soulstream은 `<InstallRoot>\agent-home`에 Claude와 Codex 로그인 정보를 따로 보관하므로 사용자의 Claude Code 및 Codex CLI 로그인은 그대로입니다. 설치 후 대시보드에서 한 번 로그인하세요. 코딩 에이전트를 연결하려면 **설정 → AI 연결과 사용량**을 여세요. Claude 행을 펼쳐 **계정 추가**를 누르세요. Codex는 대시보드에 표시되는 URL을 열어 일회용 코드를 입력하세요.

Soulstream은 Windows에 로그인할 때 `SoulstreamServer` 예약 작업으로 시작합니다. Windows 비밀번호를 저장하지 않으므로 로그인 중에만 실행됩니다. 설치기는 예약 작업을 바로 시작합니다. 현재 세션에서 작업이 시작되지 않으면 안내를 표시하고 Soulstream을 직접 시작합니다. 다음 로그인부터 예약 작업이 시작을 맡습니다.

같은 명령으로 다시 빌드하면 비밀값, 관리자 비밀번호, 데이터베이스는 보존됩니다. 설정을 다시 쓰고 서비스를 다시 시작합니다. `-PublicUrl` 또는 `-AtomPublicUrl`을 넘기지 않으면 대시보드에서 바꾼 값을 포함해 런타임 설정에 저장된 공개 주소 (**설정 → 런타임 설정 → 인증 경계**의 **Soulstream 공개 URL**과 **CORS 허용 출처**, **설정 → 런타임 설정 → Atom**의 **공개 URL**)와 atom의 `FRONTEND_URL`을 유지합니다. `config\`에서 편집한 파일은 그대로 두고 새 버전을 옆에 `.installer-new`로 저장합니다. 기존 데이터베이스의 버전이 설치할 버전보다 낮으면 업데이트 없이 중단하고 이유를 표시합니다.

Windows에서는 세션 격리가 꺼져 있으며 세션은 별도 러너가 아닌 워커 프로세스에서 실행됩니다. Antigravity와 Tailscale은 지원하지 않습니다.

제거하려면 관리자 권한 PowerShell에서 아래 명령을 실행하세요. 다른 경로에 설치했다면 `-InstallRoot <folder>`를, 설치기가 PostgreSQL을 설치하지 않았다면 `-PostgresPassword <password>`를 추가하세요. PostgreSQL 비밀번호가 필요하고 인자가 없으면 입력을 요청합니다.

```powershell
& ([scriptblock]::Create((irm 'https://raw.githubusercontent.com/eiaserinnys/soulstream/beta/install/uninstall-windows.ps1')))
```

제거기는 예약 작업과 관련 프로세스를 멈추고 삭제한 뒤 `soulstream`과 `atom` 데이터베이스, `soulstream` 역할, 설치 폴더를 삭제합니다. PostgreSQL과 코딩 에이전트 CLI는 남습니다. 설치 폴더를 지우기 전에 PostgreSQL 슈퍼유저 비밀번호 파일을 `%USERPROFILE%\.soulstream-postgres-superuser-password`(현재 사용자만 읽기)로 옮기고 비밀번호가 아니라 이 경로만 표시하며, 다음 설치가 여기서 읽습니다. 제거기는 설치 폴더에 `.soulstream-windows-install` 표시가 있을 때만 작동하므로 `%LOCALAPPDATA%\Soulstream`의 Soulstream 데스크톱 앱은 보존됩니다.

로그는 `<InstallRoot>\logs`에 있습니다. `haniel.log`, `haniel.out.log`, `haniel.err.log`와 각 서비스 로그 (`atom.log`, `orch.log`, `worker.log`)가 있습니다. 단계가 실패하면 설치기가 관련 로그 끝부분을 출력합니다.

<a id="windows-worker-installer"></a>
## Windows 워커 설치

PowerShell 설치기 ([`install/install.ps1`](../../install/install.ps1))는 Windows의 `soul-server-ts` 워커를 기존 원격 `orch-server-ts` 제어 서버에 등록합니다. 이 스크립트는 워커를 설정합니다. 오케스트레이터 설치와 데이터베이스 마이그레이션은 원격 서버에서 관리합니다.

설치 전에 Python 3.11 이상과 Node.js 24 이상을 확인합니다. Claude Code CLI, [Haniel](https://github.com/eiaserinnys/haniel), pnpm `10.32.1`이 없으면 설치합니다. `haniel.yaml`과 `.env.soul-server-ts`를 만들고 `soul-server-ts`를 빌드한 뒤 워커 서비스를 시작합니다.

대화형 설치는 다음 명령을 실행하세요.

```powershell
irm https://raw.githubusercontent.com/eiaserinnys/soulstream/main/install/install.ps1 | iex
```

비대화형 설치는 다음 명령을 실행하세요.

```powershell
& ([scriptblock]::Create((irm 'https://raw.githubusercontent.com/eiaserinnys/soulstream/main/install/install.ps1'))) `
  -NonInteractive `
  -UpstreamUrl $env:SOULSTREAM_UPSTREAM_URL `
  -AuthBearerToken $env:SOULSTREAM_AUTH_BEARER_TOKEN
```

설치기 기본값과 옵션은 다음과 같습니다.

- 기본 설치 디렉터리 (`-InstallDir`)는 `%USERPROFILE%\soulstream`입니다.
- 기본 에이전트 작업 공간 (`-WorkspaceDir`)은 `%USERPROFILE%\workspace`입니다.
- 기본 워커 포트 (`-Port`)는 `3105`입니다.
- `-NonInteractive` 모드에서는 `-UpstreamUrl` (원격 오케스트레이터 WebSocket URL)과 `-AuthBearerToken` (공유 서비스 토큰)이 필요합니다.
- Haniel 자동 반영은 기본적으로 꺼져 있습니다. 새 커밋을 찾으면 승인할 수 있도록 표시하며 승인 뒤에 가져오고 서비스를 다시 시작합니다.

<a id="running-from-source"></a>
## 소스에서 실행

모든 워크스페이스 명령은 저장소 루트에서 실행하세요.

1. Corepack을 활성화하고 의존성을 설치하세요.

```bash
corepack enable
pnpm install --frozen-lockfile
```

2. 서비스를 시작한 뒤 대시보드 설정에서 에이전트 프로필을 구성하세요.

3. 저장소 루트에 워커용 `.env.soul-server-ts`를 만드세요. 빌드 전에 준비해야 합니다. 빌드는 이 파일의 지문을 릴리스 매니페스트에 기록합니다. 이후 파일이 달라지면 워커가 `release manifest mismatch: deployment_env_identity` 오류를 표시하고 시작을 중단합니다.

```dotenv
SOULSTREAM_NODE_ID=local-worker
SOULSTREAM_UPSTREAM_URL=ws://127.0.0.1:5200/ws/node
EVENT_OUTBOX_DIR=.local/event-outbox
HOST=127.0.0.1
PORT=4205
MCP_INTERNAL_PORT=4206
ENVIRONMENT=development
```

4. 사용 중인 TypeScript 패키지를 빌드하세요.

```bash
pnpm --dir unified-dashboard build
pnpm --dir orch-server-ts build
pnpm --dir soul-server-ts build
```

나중에 `.env.soul-server-ts`를 편집하거나 새 커밋을 가져오면 워커를 시작하기 전에 `pnpm --dir soul-server-ts build`를 다시 실행하세요.

<a id="fresh-database-initialization"></a>
## 새 데이터베이스 초기화

`orch-server-ts`를 시작하기 전에 비어 있는 새 PostgreSQL 데이터베이스를 한 번 초기화하세요. `fresh-install` 명령은 이미 최신인 데이터베이스도 검증합니다. 기존 데이터베이스에 Haniel 릴리스 경로로 적용할 마이그레이션이 남아 있으면 명령은 실패로 종료합니다.

```bash
export DATABASE_URL=postgresql://user:password@127.0.0.1:5432/soulstream
SOULSTREAM_RELEASE_ID=local-1 node packages/db-schema/scripts/migrate.mjs fresh-install
```

`SOULSTREAM_RELEASE_ID`는 이 설치의 릴리스 이름입니다. 비어 있지 않은 값을 지정해야 명령이 실행됩니다. 명령은 JSON 결과 한 줄을 출력합니다. 저장소 루트에 데이터베이스 백업 기록용 `.haniel/` 폴더가 생길 수 있습니다. Git은 이 폴더를 무시합니다.

오케스트레이터를 시작하기 전에 런타임 설정에서 공개 URL과 대시보드 폴더를 지정하세요. 위 `fresh-install` 명령을 실행한 셸에는 `DATABASE_URL`이 설정되어 있습니다.

```bash
DATABASE_URL="$DATABASE_URL" corepack pnpm --dir orch-server-ts runtime-config:recover \
  --set authBoundary.soulstreamPublicUrl=http://127.0.0.1:5200 \
  --set orchestrator.dashboardDir="$PWD/unified-dashboard/dist"
```

오케스트레이터를 시작하세요.

```bash
ENVIRONMENT=development \
HOST=127.0.0.1 \
PORT=5200 \
DATABASE_URL="$DATABASE_URL" \
pnpm --dir orch-server-ts start
```

**설정 → 런타임 설정**의 **Claude OAuth**에는 선택 항목인 OAuth **클라이언트 ID**와 **콜백 URL**이 있습니다. 둘 다 비워 두면 브라우저에서 Claude 계정을 연결하는 절차만 꺼지고 오케스트레이터와 다른 기능은 동작합니다. OAuth 애플리케이션이 있다면 그곳에 두 값을 입력하고 해당 애플리케이션에 콜백 URL (예를 들어 `http://127.0.0.1:5200/api/nodes/claude-auth/callback`)을 등록하세요.

**설정 → 런타임 설정 → 오케스트레이터**의 **대시보드 폴더**를 비워 두면 오케스트레이터는 대시보드를 제공하지 않으며 `GET /`에 `404`를 반환합니다. 먼저 대시보드를 빌드하고 (4단계) **대시보드 폴더**를 `unified-dashboard/dist`로 설정하세요.

두 번째 터미널에서 저장소 루트의 `.env.soul-server-ts`를 읽도록 그 위치에서 워커를 시작하세요.

```bash
node soul-server-ts/dist/main.js
```

에이전트가 워커의 MCP 서버를 쓰게 하려면 **설정 → 런타임 설정 → 노드 기본값**에서 **MCP 사용**을 켜고 저장한 뒤 워커를 다시 시작하세요. **MCP 경로**의 기본값은 `/mcp`입니다. 나머지 워커 설정도 **설정 → 런타임 설정**에 있으며 워커를 다시 시작하면 적용됩니다.

번들링 없이 워커를 개발할 때는 다음 명령도 쓸 수 있습니다.

```bash
pnpm --dir soul-server-ts dev
```

기본 로컬 엔드포인트는 다음과 같습니다.

- 웹 대시보드 (`http://127.0.0.1:5200/`).
- 오케스트레이터 상태 확인 (`http://127.0.0.1:5200/api/health`). 오케스트레이터는 `/health`에 JSON을 응답하지 않으며 **대시보드 폴더**를 지정하면 `/health`가 대시보드 페이지를 반환합니다.
- 워커 상태 확인 (`http://127.0.0.1:4205/health`). `source_commit`은 빌드 때 체크아웃한 `HEAD`입니다. `git pull` 뒤에도 다시 빌드할 때까지 이전 커밋을 표시합니다.
- 노드 내부 MCP 엔드포인트 (`http://127.0.0.1:4206/mcp/internal`). `127.0.0.1`에 바인딩되며 공개 워커 리스너에는 MCP 경로가 없습니다.

<a id="dashboard-dev-server"></a>
## 대시보드 개발 서버

핫 모듈 교체를 지원하는 `unified-dashboard`의 Vite 개발 서버를 실행하려면 `VITE_API_BASE`에 실행 중인 오케스트레이터 주소를 지정하세요. 이 값이 없으면 개발 서버가 시작되지 않습니다.

```bash
VITE_API_BASE=http://localhost:5200 pnpm --dir unified-dashboard dev
```

빌드된 `dist/`의 정적 미리보기인 `vite preview`는 `VITE_API_BASE` 없이 시작할 수 있습니다. 미리보기에서 `/api`와 `/cogito`를 오케스트레이터로 프록시할 때만 지정하세요.

<a id="mobile-app-dev-start"></a>
## 모바일 앱 개발 서버 시작

`soul-app`은 pnpm 워크스페이스 밖의 독립 Expo 패키지입니다. `npm --prefix soul-app`으로 의존성을 설치하고 Expo 개발 서버를 시작하세요.

```bash
npm --prefix soul-app ci
npm --prefix soul-app start
```

플랫폼별 Expo 스크립트는 [`soul-app/package.json`](../../soul-app/package.json)에 있습니다.

```bash
npm --prefix soul-app run ios
npm --prefix soul-app run android
npm --prefix soul-app run web
```

<a id="if-an-install-or-update-fails"></a>
## 설치나 업데이트가 실패했을 때

실패 메시지를 읽고 `journalctl -u soulstream-orch`, `journalctl -u soulstream-worker`, `journalctl -u soulstream-atom` 중 해당 명령으로 서비스 로그를 확인하세요. 설치기 로그는 `/var/log/soulstream-install.log`에 있습니다. 원인을 고친 뒤 같은 명령을 다시 실행하세요.
