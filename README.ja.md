# Soulstream

[English](README.md) | [한국어](README.ko.md) | **日本語** | [简体中文](README.zh-Hans.md)

**Soulstreamはコーディングエージェントと作業するための個人用ワークスペースです。** Claude CodeやCodexなどに仕事を任せ、複数のタスクの進捗と結果を一か所で確認できます。次の会話でも作業の続きを始められます。

> **公開ベータ版。** root権限のある新規Debian 13（`x86_64`）サーバーでSoulstreamを実行してください。最初に[インストールの前に](#before-you-install)をお読みください。

ダッシュボード、atom、新規インストールに含まれる初期指示とスキルは、韓国語、英語、日本語、簡体字中国語に対応しています。ダッシュボードの言語は**設定 → 画面と文字 → 言語**で変更できます。[インストーラーは通常、システムの言語を使います](docs/guide/installation.ja.md#installer-language)。繁体字中国語の環境では英語を使います。

![Soulstreamダッシュボード](docs/screenshots/dashboard.png)

スクリーンショットは韓国語の画面にサンプルデータを表示したものです。

<a id="how-it-works"></a>
## 仕組み

```mermaid
flowchart LR
  Ask["You ask for work in a conversation"] --> Card["A card holds the request and check items"]
  Card --> Session["An agent session (Claude Code, Codex, and others) does the work"]
  Session --> Results["Progress, results, and evidence collect on the card"]
  Results --> Review["You review: complete the card or ask for fixes"]
  Review --> Next["The next conversation continues from the same context"]
```

- **仕事を任せる。** 会話で依頼すると、確認項目付きのカードが作られ、エージェントセッションが作業します。
- **進捗を確認する。** アシスタントとの会話の横にある報告ボードには、進行中のカードと最近完了したカードが並びます。セッションの出力はリアルタイムで表示されます。
- **根拠を見てレビューする。** 各確認項目に結果と根拠が付きます。カードを完了するか、コメントや追加のメッセージで修正を依頼できます。
- **作業を再開する。** カード、セッション履歴、atomの指示が残るため、次の会話でも同じ文脈で作業を続けられます。

![確認項目、記録済みの結果、関連するレビューセッションを表示したカード詳細](docs/screenshots/card-detail.png)

<a id="install"></a>
## インストール

<a id="before-you-install"></a>
### インストールの前に

- **対象読者。** Linuxサーバーを用意してSSHで接続し、`journalctl`でサービスログを読めることが前提です。更新に失敗したときは自分で復旧します。
- **エージェントの権限。** インストール直後の設定では、Claude、Codex、Antigravityが承認を求めずに`soulstream`ユーザーで実行されます。そのアカウントがアクセスできるファイルを編集し、コマンドを実行できます。セッションの隔離は初期状態で無効です。他のデータがない専用サーバーかVMにインストールしてください。
- **更新の失敗。** サービスの停止後に更新に失敗すると、原因を直して同じコマンドを再実行するまでサービスは停止したままです。データベースも手動で復旧します。詳しくは[セキュリティと権限](docs/guide/installation.ja.md#security-and-permissions)を参照してください。

新規Debian 13（`x86_64`）サーバーで、`root`として次のコマンドを実行してください。推奨構成は2 vCPU以上、RAM 4 GB以上、ディスク40 GB以上です。

```bash
bash -c 'set -euo pipefail; (command -v curl >/dev/null 2>&1 && test -f /etc/ssl/certs/ca-certificates.crt) || (apt-get update && apt-get install -y curl ca-certificates); tmp=$(mktemp); trap "rm -f \"$tmp\"" EXIT; curl -fsSL https://raw.githubusercontent.com/eiaserinnys/soulstream/beta/install/install.sh -o "$tmp"; bash "$tmp" --backends claude,codex'
```

既定ではSoulstreamとatomの検証済み`beta`チャンネルをインストールします。最新の開発コミットを使う場合は、`beta`の代わりに`main`から`install.sh`をダウンロードし、`--ref main --atom-ref main`を指定してください。

`--backends`には、`claude`、`codex`、`antigravity`から使うバックエンドをカンマ区切りで指定します（既定値は`claude,codex`）。先頭の値が既定のプロファイルに使われます。`--ref`、`--atom-ref`、`--tailscale`などは[インストールガイド](docs/guide/installation.ja.md)を参照してください。

対話端末では、Soulstreamとatomで共通の管理者パスワードを求められます。Enterキーを押すとパスワードが生成され、インストールの最後に一度だけ表示されます。非対話で実行する場合は`--admin-password-file <path>`を指定してください。後から変更する場合は[管理者パスワードの変更](docs/guide/installation.ja.md#changing-the-administrator-password)を参照してください。

インストーラーはダッシュボード、オーケストレーター、実行ワーカー、atom（指示やスキルを保存する知識ツリー）、PostgreSQL、3つのsystemdサービスをセットアップします。構成の詳細は[Linuxの1行インストーラー](docs/guide/installation.ja.md#linux-one-line-installer)を参照してください。

<a id="after-installing"></a>
### インストール後

次の3つの手順を順に進めてください。

#### ダッシュボードとatomを開く

既定のパスワードモードでは、両方のサービスが`127.0.0.1`でのみ接続を受け付けます。SSHで両方のポートを転送し、手元のブラウザーで開いてください。

```bash
ssh -L 127.0.0.1:5200:127.0.0.1:5200 -L 127.0.0.1:4200:127.0.0.1:4200 user@example.com
```

Soulstreamは`http://127.0.0.1:5200`、atomは`http://127.0.0.1:4200`で開きます。どちらもインストール時に設定した管理者パスワードを使います。Enterキーで生成した場合は、端末に一度だけ表示されたパスワードを使ってください。端末を使わずインストールした場合や、保存済みのパスワードを後で確認する場合は、サーバー上で次を実行してください。

```bash
sudo cat /home/soulstream/soulstream/.admin-password
```

管理者パスワードを後で変更するには、対話型SSHセッションで`root`として次のコマンドを実行してください。端末に新しいパスワードの入力を求める表示が出ます。

```bash
bash -c 'set -euo pipefail; tmp=$(mktemp); trap "rm -f \"$tmp\"" EXIT; curl -fsSL https://raw.githubusercontent.com/eiaserinnys/soulstream/beta/install/install.sh -o "$tmp"; bash "$tmp" --backends claude,codex --set-admin-password'
```

このコマンドはサーバーを`beta`チャンネルの最新の検証済みバージョンに更新し、新しいパスワードを両方のサービスにすぐ適用します。端末なしで変更するには`--set-admin-password`の代わりに`--admin-password-file <path>`を指定してください。詳しくは[管理者パスワードの変更](docs/guide/installation.ja.md#changing-the-administrator-password)を参照してください。

#### コーディングエージェントを接続する

管理者でログインし、**設定 → コーディングエージェントの接続**を開いて、ブラウザーからClaude、Codex、Antigravityを接続してください。

- **Claude**はインストーラーが有効にしたアカウントプールを使います。Claudeの行を展開し、**アカウント追加**を選んでください。
- **Codex**はデバイスコード認証を使います。ダッシュボードに表示されたURLを開き、ワンタイムコードを入力してください。デバイスコード認証が無効だと表示された場合は、ChatGPTの設定のセキュリティ項目から有効にし、もう一度試してください。
- **Antigravity**はGoogle認証を使います。ダッシュボードに表示されたURLを開き、受け取ったコードをダッシュボードに貼り付けてください。

ダッシュボードを使えない場合は、[インストールガイド](docs/guide/installation.ja.md)にあるCodexとAntigravityのSSHログイン手順を参照してください。

#### 最初の仕事を依頼する

ダッシュボードは既定でアシスタント用の常駐セッション画面を開きます。最初のコーディングエージェントを接続すると、Soulstreamが既定の常駐セッションを作って開きます。そこで最初の仕事を依頼してください。

次の依頼を貼り付けて一連の操作を試せます。英語以外でインストールした場合は、例のフォルダーとガイドをインストール時の名前に置き換えてください。日本語でインストールした場合は**ワークスペース**と**Soulstreamガイド**です。

```text
Create a card in the Workspace folder and start it right away. Use the Soulstream guide in atom to write a one-page introduction to Soulstream. Explain what it is, describe three core features, and show how to get started. Track those three parts as check items, link each one to the document, and send it to me for review.
```

アシスタントが**ワークスペース**フォルダーにカードを作ると、エージェントセッションが作業を始めます。数分後、会話の横にレビュー用のカードが表示されます。各確認項目のリンクからダッシュボードで文書を開けます。**完了**を選ぶとカードが閉じます。

![アシスタントが最初の依頼をレビュー待ちのカードにした画面](docs/screenshots/first-run-review.png)

![確認項目のリンクから開いた最初の依頼の文書](docs/screenshots/first-run-document.png)

どちらも新規インストール直後の画面です。

<a id="update-and-uninstall"></a>
### 更新とアンインストール

同じインストールコマンドを再実行すると[更新](docs/guide/installation.ja.md#updating)できます。ローカルの変更が見つかると、サービスを停止する前に処理を中断します。専用サーバーからSoulstreamとatomを削除するには[アンインストール](docs/guide/installation.ja.md#uninstalling)を参照してください。

<a id="other-options"></a>
### その他のインストール方法

WindowsでDockerを使わず一式を実行するには、管理者権限のPowerShellで`irm https://raw.githubusercontent.com/eiaserinnys/soulstream/main/install/install-windows.ps1 | iex`を実行してください。詳しくは[Windowsのフルインストーラー](docs/guide/installation.ja.md#windows-full-installer)を参照してください。Windowsにワーカーを追加する場合は[Windowsのワーカーインストーラー](docs/guide/installation.ja.md#windows-worker-installer)、Node.js 22.5以上、pnpm 10.32.1、PostgreSQLで実行する場合は[ソースから実行する](docs/guide/installation.ja.md#running-from-source)を参照してください。

<a id="documentation"></a>
## ドキュメント

- [基本概念](docs/guide/concepts.md)はフォルダー、カード、セッション、アシスタント用の常駐セッション、エージェント、モデルプリセット、ノードを説明します。まず[機能の概要](docs/guide/concepts.md#feature-overview)をお読みください。
- [アーキテクチャ](docs/guide/architecture.md)にはシステム構成図、制御プレーンとワーカーの役割、複数ノード間のルーティング、バックエンド、リポジトリの構成があります。
- [インストールガイド](docs/guide/installation.ja.md)にはLinuxの1行インストーラー、更新、Tailscale Serve、アンインストール、Windowsのフルインストーラーとワーカーインストーラー、ソースビルド、データベースの初期化、ローカル開発サーバーの手順があります。
- [設定](docs/guide/configuration.md)はオーケストレーターとワーカーの環境変数、`agents.yaml`、インストーラーが管理するファイル、atomの設定、モデルカタログのデータファイル、シークレットの扱いを説明します。
- [エージェントとツール](docs/guide/agents-and-tools.md)はスキルカタログ（`load_skill`）、MCPツールグループ、作業ツリー、ページ、定期ジョブ、カスタムビュー、添付ファイル、利用統計を説明します。
- [開発](docs/guide/development.md)にはパッケージの型チェックとテストのスクリプト、Playwrightのテストスイート、スクリーンショットの再生成手順、内部アーキテクチャの資料があります。
- [デプロイ](docs/guide/deployment.md)はHanielのリリースマニフェスト、データベース移行の一元管理、ワーカーのロールアウトを説明します。
