# Soulstream

[English](README.md) | **한국어** | [日本語](README.ja.md) | [简体中文](README.zh-Hans.md)

**Soulstream은 코딩 에이전트와 일하는 개인 작업 공간입니다.** Claude Code, Codex 등 여러 에이전트에 일을 맡기고, 여러 작업의 진행과 결과를 한곳에서 확인하세요. 다음 대화에서도 하던 일을 이어갈 수 있습니다.

> **공개 베타.** 루트 권한이 있는 새 Debian 13 (`x86_64`) 서버에서 Soulstream을 실행하세요. [설치 전 확인 사항](#before-you-install)을 먼저 읽으세요.

대시보드와 atom, 새 설치에 포함되는 기본 지침과 스킬은 한국어, 영어, 일본어, 중국어 간체를 지원합니다. 대시보드 언어는 **설정 → 화면과 읽기 → 언어**에서 바꿀 수 있습니다. [설치기는 기본적으로 시스템 언어를 사용하며](docs/guide/installation.ko.md#installer-language), 중국어 번체 환경에서는 영어를 사용합니다.

![Soulstream 대시보드](docs/screenshots/dashboard.png)

스크린샷은 한국어 화면에 예시 데이터를 띄운 모습입니다.

<a id="how-it-works"></a>
## 작동 방식

```mermaid
flowchart LR
  Ask["You ask for work in a conversation"] --> Card["A card holds the request and check items"]
  Card --> Session["An agent session (Claude Code, Codex, and others) does the work"]
  Session --> Results["Progress, results, and evidence collect on the card"]
  Results --> Review["You review: complete the card or ask for fixes"]
  Review --> Next["The next conversation continues from the same context"]
```

- **일 맡기기.** 대화로 요청하면 확인 항목이 담긴 카드가 생기고, 에이전트 세션이 일을 합니다.
- **진행 확인.** 비서 대화 옆 상황판에서 진행 중이거나 최근 완료된 카드를 볼 수 있습니다. 세션 출력은 실시간으로 표시됩니다.
- **결과 검수.** 확인 항목마다 결과와 근거가 있습니다. 카드를 완료하거나 커멘트와 후속 메시지로 수정을 요청할 수 있습니다.
- **이어서 작업.** 카드, 세션 기록, atom 지침이 남아 다음 대화에서도 같은 맥락으로 일할 수 있습니다.

![확인 항목, 기록된 결과, 연결된 검수 세션이 보이는 검수 중 카드 상세](docs/screenshots/card-detail.png)

<a id="install"></a>
## 설치

<a id="before-you-install"></a>
### 설치 전 확인 사항

- **대상 독자.** Linux 서버를 준비하고 SSH로 접속할 수 있어야 합니다. `journalctl`로 서비스 로그를 보고 업데이트 실패 시 직접 복구할 수 있어야 합니다.
- **에이전트 권한.** 기본 설정에서 Claude, Codex, Antigravity는 승인 요청 없이 `soulstream` 사용자로 실행됩니다. 해당 계정이 접근할 수 있는 파일을 편집하고 명령을 실행할 수 있습니다. 세션 격리는 기본적으로 꺼져 있습니다. 다른 데이터가 없는 전용 서버나 VM에 설치하세요.
- **업데이트 실패.** 서비스가 멈춘 뒤 업데이트가 실패하면, 원인을 고쳐 같은 명령을 다시 실행할 때까지 서비스는 멈춘 상태로 남습니다. 데이터베이스도 직접 복구해야 합니다. 자세한 내용은 [보안 및 권한](docs/guide/installation.ko.md#security-and-permissions)을 참고하세요.

새 Debian 13 (`x86_64`) 서버에서 `root`로 한 줄 설치 명령을 실행하세요. 2 vCPU, RAM 4 GB, 디스크 40 GB 이상을 권장합니다.

```bash
bash -c 'set -euo pipefail; (command -v curl >/dev/null 2>&1 && test -f /etc/ssl/certs/ca-certificates.crt) || (apt-get update && apt-get install -y curl ca-certificates); tmp=$(mktemp); trap "rm -f \"$tmp\"" EXIT; curl -fsSL https://raw.githubusercontent.com/eiaserinnys/soulstream/beta/install/install.sh -o "$tmp"; bash "$tmp" --backends claude,codex'
```

기본값은 검증된 Soulstream과 atom의 `beta` 채널입니다. 최신 개발 커밋을 설치하려면 `beta` 대신 `main`에서 `install.sh`를 내려받고 `--ref main --atom-ref main`을 넘기세요.

`--backends`에는 `claude`, `codex`, `antigravity` 중 사용할 백엔드를 쉼표로 구분해 적습니다 (기본값은 `claude,codex`). 첫 번째 백엔드가 기본 프로필에 쓰입니다. `--ref`, `--atom-ref`, `--tailscale` 등은 [설치 안내](docs/guide/installation.ko.md)를 참고하세요.

대화형 터미널에서는 Soulstream과 atom이 함께 쓰는 관리자 비밀번호를 묻습니다. Enter를 누르면 비밀번호를 만들고 설치 끝에 한 번 표시합니다. 비대화형으로 설치할 때는 `--admin-password-file <path>`를 넘기세요. 설치 뒤에는 [관리자 비밀번호 변경](docs/guide/installation.ko.md#changing-the-administrator-password) 절을 참고하세요.

설치기는 대시보드, 오케스트레이터, 실행 워커, atom (지침과 스킬을 저장하는 지식 트리), PostgreSQL, systemd 서비스 세 개를 설정합니다. 전체 구성은 [Linux 한 줄 설치](docs/guide/installation.ko.md#linux-one-line-installer)에서 확인할 수 있습니다.

<a id="after-installing"></a>
### 설치 후

아래 세 단계를 차례로 진행하세요.

#### 대시보드와 atom 열기

기본 비밀번호 모드에서 두 서비스는 `127.0.0.1`에서만 연결을 받습니다. SSH로 두 포트를 전달해 로컬 브라우저에서 여세요.

```bash
ssh -L 127.0.0.1:5200:127.0.0.1:5200 -L 127.0.0.1:4200:127.0.0.1:4200 user@example.com
```

Soulstream은 `http://127.0.0.1:5200`, atom은 `http://127.0.0.1:4200`에서 엽니다. 둘 다 설치할 때 정한 관리자 비밀번호를 씁니다. Enter를 눌러 생성했다면 터미널에 한 번 표시된 비밀번호를 쓰세요. 터미널 없이 설치했거나 저장된 비밀번호를 다시 확인하려면 서버에서 다음 명령을 실행하세요.

```bash
sudo cat /home/soulstream/soulstream/.admin-password
```

나중에 관리자 비밀번호를 바꾸려면 대화형 SSH 세션에서 `root`로 다음 명령을 실행하세요. 터미널에 새 비밀번호 입력창이 나옵니다.

```bash
bash -c 'set -euo pipefail; tmp=$(mktemp); trap "rm -f \"$tmp\"" EXIT; curl -fsSL https://raw.githubusercontent.com/eiaserinnys/soulstream/beta/install/install.sh -o "$tmp"; bash "$tmp" --backends claude,codex --set-admin-password'
```

이 명령은 서버를 `beta` 채널의 최신 검증 버전으로 업데이트하고, 두 서비스에 새 비밀번호를 바로 적용합니다. 터미널 없이 바꾸려면 `--set-admin-password` 대신 `--admin-password-file <path>`를 넘기세요. 자세한 내용은 [관리자 비밀번호 변경](docs/guide/installation.ko.md#changing-the-administrator-password)을 참고하세요.

#### 코딩 에이전트 연결

관리자로 로그인한 뒤 **설정 → 코딩 에이전트 연결**을 열어 브라우저에서 Claude, Codex, Antigravity를 연결하세요.

- **Claude**는 설치기가 켜 둔 계정 풀을 사용합니다. Claude 행을 펼치고 **계정 추가**를 누르세요.
- **Codex**는 기기 코드 인증을 사용합니다. 대시보드에 표시된 URL을 열고 일회용 코드를 입력하세요. 대시보드에서 기기 코드 인증이 꺼져 있다고 알리면 ChatGPT 설정의 보안에서 켜고 다시 시도하세요.
- **Antigravity**는 Google 인증을 사용합니다. 대시보드의 URL을 열고 받은 코드를 대시보드에 붙여넣으세요.

대시보드를 쓸 수 없다면 [설치 안내](docs/guide/installation.ko.md)의 Codex와 Antigravity SSH 로그인 방법을 참고하세요.

#### 첫 작업 맡기기

대시보드는 기본적으로 영구 비서 세션 화면을 엽니다. 첫 코딩 에이전트를 연결하면 Soulstream이 기본 영구 비서 세션을 만들어 엽니다. 그곳에서 첫 작업을 요청하세요.

아래 요청을 복사해 작업 흐름을 한 번 따라가 보세요. 영어로 설치하지 않았다면 예시의 폴더와 안내 이름을 실제 설치된 이름으로 바꾸세요. 한국어 설치에서는 폴더가 **작업실**, atom의 안내가 **소울스트림 안내**입니다.

```text
Create a card in the Workspace folder and start it right away. Use the Soulstream guide in atom to write a one-page introduction to Soulstream. Explain what it is, describe three core features, and show how to get started. Track those three parts as check items, link each one to the document, and send it to me for review.
```

비서가 **작업실** 폴더에 카드를 만들면 에이전트 세션이 일을 시작합니다. 몇 분 뒤 대화 옆에 검수할 카드가 나타납니다. 각 확인 항목의 링크를 열면 대시보드에서 문서를 볼 수 있습니다. **완료**를 누르면 카드가 닫힙니다.

![비서가 첫 요청을 검수 대기 카드로 만든 모습](docs/screenshots/first-run-review.png)

![확인 항목 링크에서 연 첫 작업 문서](docs/screenshots/first-run-document.png)

두 스크린샷은 새로 설치한 환경에서 찍었습니다.

<a id="update-and-uninstall"></a>
### 업데이트와 제거

같은 설치 명령을 다시 실행하면 [업데이트](docs/guide/installation.ko.md#updating)합니다. 로컬 변경을 발견하면 서비스를 멈추기 전에 중단합니다. 전용 서버에서 Soulstream과 atom을 지우려면 [제거](docs/guide/installation.ko.md#uninstalling)를 참고하세요.

<a id="other-options"></a>
### 다른 설치 방법

Docker 없이 Windows에 전체 구성을 설치하려면 관리자 권한으로 연 PowerShell에서 `irm https://raw.githubusercontent.com/eiaserinnys/soulstream/main/install/install-windows.ps1 | iex`를 실행하세요. [Windows 전체 설치](docs/guide/installation.ko.md#windows-full-installer)에 자세한 설명이 있습니다. Windows에 워커를 추가하려면 [Windows 워커 설치](docs/guide/installation.ko.md#windows-worker-installer)를, Node.js 22.5 이상, pnpm 10.32.1, PostgreSQL로 실행하려면 [소스에서 실행](docs/guide/installation.ko.md#running-from-source)을 참고하세요.

<a id="documentation"></a>
## 문서

- [개념](docs/guide/concepts.md)은 폴더, 카드, 세션, 영구 비서 세션, 에이전트, 모델 프리셋, 노드를 설명합니다. [기능 개요](docs/guide/concepts.md#feature-overview)부터 읽으세요.
- [아키텍처](docs/guide/architecture.md)에는 시스템 구성도, 제어 서버와 워커의 역할, 여러 노드 간 라우팅, 백엔드, 저장소 구조가 있습니다.
- [설치 안내](docs/guide/installation.ko.md)에는 Linux 한 줄 설치, 업데이트, Tailscale Serve, 제거, Windows 전체 설치와 워커 설치, 소스 빌드, 데이터베이스 초기화, 로컬 개발 서버 실행 방법이 있습니다.
- [설정](docs/guide/configuration.md)은 오케스트레이터와 워커 환경 변수, `agents.yaml`, 설치기가 관리하는 파일, atom 설정, 모델 카탈로그 데이터 파일, 비밀값 관리를 다룹니다.
- [에이전트와 도구](docs/guide/agents-and-tools.md)는 스킬 카탈로그 (`load_skill`), MCP 도구 그룹, 워크트리, 페이지, 반복 작업, 사용자 지정 보기, 첨부 파일, 사용 통계를 설명합니다.
- [개발](docs/guide/development.md)에는 패키지 타입 검사와 시험 스크립트, Playwright 시험 모음, 스크린샷 갱신, 내부 아키텍처 참고 자료가 있습니다.
- [배포](docs/guide/deployment.md)는 Haniel 릴리스 매니페스트, 중앙 데이터베이스 마이그레이션 권한, 워커 배포를 설명합니다.
