# インストールガイド

[English](installation.md) | [한국어](installation.ko.md) | **日本語** | [简体中文](installation.zh-Hans.md)

Linuxの1行インストーラーによるインストール、更新、Tailscale Serve、アンインストールの手順です。Windowsのフルインストーラーとワーカーインストーラー、ソースからSoulstream一式を実行する手順も説明します。

<a id="installer-language"></a>
## インストール言語

新規インストールでは、`install.sh`の`--lang <language>`またはWindowsのフルインストーラーの`-Lang <language>`で、利用可能な言語を指定できます。言語コードは`ko`、`en`、`ja`、`zh-Hans`です。atomのシード状態に保存済みの言語があれば、その言語を使います。別の言語を指定するとインストールを中断します。

言語の保存も指定もない場合、Windowsのフルインストーラーは`Get-UICulture`で表示言語を読み取り、`--ui-culture`として言語の選択処理に渡します。macOSとLinuxのシェルインストーラーは`LC_ALL`、`LC_MESSAGES`、`LANG`の順に調べ、空でない最初の値を使います。

- 韓国語のロケールは`ko`、日本語のロケールは`ja`を選びます。
- `zh`、`zh-CN`、`zh-SG`、`zh-Hans`などの中国語ロケールは`zh-Hans`を選びます。繁体字中国語の`zh-TW`、`zh-HK`、`zh-MO`、`zh-Hant`は`en`を選びます。
- ほかのロケールや値が空の場合は`en`を選びます。検出した言語の翻訳が未完成なら、`en`、次に`ko`を使います。

対話端末で言語を検出し、2つ以上の言語を利用できる場合、インストーラーが言語の選択を求めます。Enterキーを押すと検出した言語、またはその代替言語が選ばれます。非対話で実行する場合は、この既定値を自動で使います。

インストール後は**設定 → 画面と文字 → 言語**でダッシュボードの表示言語を変更できます。設定はアカウントに保存されます。atomの初期指示とスキルはインストール時の言語のままです。

<a id="connecting-atom"></a>
## Atomへの接続

LinuxまたはWindowsのフルインストーラーで新規インストールするとき、Atomが管理者キーに対応していれば、インストーラーがSoulstreamをAtomに接続します。管理者キーはSoulstreamのデータベースに保存され、自動同期は初期状態ではオフです。Soulstream管理者は**設定 → Atom**でフォルダーを対応付けて同期を実行でき、同じ画面の**接続を解除**で接続を解除できます。更新時は既存の接続が維持されます。未接続のまま更新した場合は**設定 → Atom**から接続できます。

<a id="linux-one-line-installer"></a>
## Linuxの1行インストーラー

新規Debian 13（`x86_64`）サーバーで、`root`としてインストーラーを実行してください。推奨構成は2 vCPU以上、RAM 4 GB以上、ディスク40 GB以上です。インストーラーはRAMが3.5 GiB以上あり、`/`に20 GB以上の空きがあることを確認します。

```bash
bash -c 'set -euo pipefail; (command -v curl >/dev/null 2>&1 && test -f /etc/ssl/certs/ca-certificates.crt) || (apt-get update && apt-get install -y curl ca-certificates); tmp=$(mktemp); trap "rm -f \"$tmp\"" EXIT; curl -fsSL https://raw.githubusercontent.com/eiaserinnys/soulstream/beta/install/install.sh -o "$tmp"; bash "$tmp"'
```

`--backends`には、`claude`、`codex`、`antigravity`から使うバックエンドをカンマ区切りで指定します（既定値は`claude,codex,antigravity`）。既定の常駐セッションのエージェントは、既定のエージェントセットのPASエージェントであるソ・ソヨン(PAS)（`seosoyoung-pas`）です。`--ref`と`--atom-ref`を省略すると、Soulstreamとatomはいずれも検証済みの`origin/beta`ブランチからインストールされます。最新の開発コミットを使うには、`beta`の代わりに`main`から`install.sh`をダウンロードし、`--ref main --atom-ref main`を指定してください。Soulstreamには`--ref <ref>`、atomには`--atom-ref <ref>`を指定して、ブランチ、タグ、コミットを固定できます。

Linux では既定でインストール時に Antigravity CLI をダウンロードします。ダッシュボードで同意フレーズを入力して利用規約に同意するまで、Antigravity は無効です。

`--worker-port <port>`（1024～65534、既定値は`4205`）は、ワーカーのループバックポートを変更します。MCPポートはその次の番号（既定では`4206`）になります。WSLなど、同じコンピューター上の別のSoulstreamワーカーがすでに`4205`を使っている場合に指定してください。このオプションを省略して再実行すると、前回のポートを維持します。

`--public-url <url>`と`--atom-public-url <url>`は、ブラウザーでダッシュボードとatomを開くアドレスを設定します。このアドレスは、**設定 → ランタイム設定 → 認証境界**の**Soulstream公開URL**と、**設定 → ランタイム設定 → Atom**の**公開URL**です。パスワードモード専用で、`--tailscale`とは併用できません。既定の`http://127.0.0.1:5200`と`http://127.0.0.1:4200`とは異なるアドレスでアクセスする場合に使います。別のローカルポートを使うSSHトンネルや、自分で設定したリバースプロキシが該当します。`http://127.0.0.1:15200`のように、パスを含まない`http://`または`https://`のオリジンを指定してください。パスワードモードで再実行すると、ダッシュボードで変更した値を含め、ランタイム設定に保存されたアドレスを維持します。Tailscaleモードでは実行するたびに、現在のtailnet名からアドレスを書き直します。保存した値はサービスの再起動後に適用されます。

Soulstreamダッシュボードとatomは、同じ管理者パスワードを使います。

- 新規インストールで`stdin`が端末であり`/dev/tty`を開ける場合、パッケージのインストール前に管理者パスワードの入力を2回求めます。最初の入力でEnterキーを押すと、16進数24桁のランダムなパスワードを生成し、最後に端末に一度だけ表示します。`/var/log/soulstream-install.log`には記録しません。
- `--admin-password-file <path>`を指定すると、新規インストールでも更新でも、入力を求めずに1行のファイルから管理者パスワードを読み取ります。パスワードが`ps`に表示されないよう、コマンドラインではファイルパスを指定します。
- `--set-admin-password`を指定すると、パスワードがすでにあっても`/dev/tty`で新しい管理者パスワードを求めます。Enterキーを押すと新しいパスワードを生成します。
- パスワードのオプションを省略し、`stdin`が端末でないか`/dev/tty`を開けない場合、新規インストールは停止せずにランダムなパスワードを生成します。`/home/soulstream/soulstream/.admin-password`（`0600`）に保存し、最後に`sudo cat`コマンドを表示します。擬似端末を引き継ぐ無人実行では、`</dev/null`を付けて入力を省略してください。
- パスワードは印字可能なASCII文字8～128文字を1行で指定します。先頭と末尾の空白、`#`、`\`、`'`、`"`、`` ` ``は使えません。途中の空白やその他のASCII記号（`$`、`!`、`@`、`%`、`^`、`&`、`*`、`=`、`;`、`:`など）は、Soulstreamとatomの両方でそのまま保持します。

インストーラーは次の項目を1台のサーバーにセットアップします。

- Soulstreamのダッシュボード、オーケストレーター、ワーカー。
- 指示とスキルを保存する知識ツリーatom（`/home/soulstream/atom`、ループバックポート`4200`）、専用のPostgreSQLデータベース、APIキー。
- atomの初期指示とスキル。
- 選択したバックエンドごとの既定のエージェント（`claude-default`、`codex-default`、`antigravity-default`）。ダッシュボードの設定で編集できる中央エージェントプロファイルとして作成します。再実行しても既存のプロファイルは変更せず、古いローカルプロファイルファイルの有無にかかわらず中央プロファイルを作成します。これに加えて、既定の指示と一式になった既定のエージェントセットも作成します。一覧と条件は[Default agents created by the installers](configuration.md#default-agents-created-by-the-installers)を参照してください。
- インストール時に有効化して起動する3つのsystemdサービス（`soulstream-atom.service`、`soulstream-orch.service`、`soulstream-worker.service`）。

インストーラーは必要なパッケージをインストールし、`soulstream`ユーザーを作成します。Node.js、選択したCLI、PostgreSQLを準備し、Soulstreamとatomをクローンします。atomをビルドして起動した後、APIキーを発行して初期指示を読み込みます。次にSoulstreamを設定してビルドし、スキーマを初期化してsystemdで起動します。ローカルのワークスペースフォルダーを作成し、サービスの接続と認証を確認します。ログは`/var/log/soulstream-install.log`にあります。

初期指示の読み込みは、新規インストールでatomツリーが空の場合に一度だけ行います。再実行や更新でatom内の編集済みの指示を上書きしたり、新しい初期項目を既存のインストールに追加したりすることはありません。`Atom instructions:`に表示される警告は次の意味です。

- 既存のatomツリーがあったため、初期指示を読み込みませんでした。
- 作成後に変更されたシードカードを保持しました。
- スキルカタログなど、設定から参照するノードがatomで削除されたため、リンクを空にしました。
- `config/.atom-seed-map.json`の項目が有効なUUIDではなかったため無視しました（`atom seed map: ignored invalid value`）。

インストールの最後に、モデルプリセットの状態を更新します。最大6回、1回につき60秒、再試行の間隔は10秒です。更新に失敗してもインストールは続行します。

インストール後、ダッシュボードの**設定 → AI接続と使用量**を開くと、サーバーでコマンドを実行せずにClaude、Codex、Antigravityを接続できます。そのノードのモデルプリセットはすぐに更新されます。

- **Claude**はインストーラーが有効にしたアカウントプールを使うため、アカウントが0件でも動作します。Claudeの行を展開し、**アカウント追加**を選んでください。プールの保存先がまだない間は、ワーカーが起動するたびに既存の`~/.claude/.credentials.json`の取り込みを試みます。アカウントの確認に失敗した場合は取り込みを省略します。
- **Codex**はデバイスコード認証を使います。ダッシュボードに表示されたURLを開き、ワンタイムコードを入力してください。デバイスコード認証が無効だと表示された場合は、ChatGPTの設定のセキュリティ項目で有効にして再試行してください。
- **Antigravity**はGoogle認証を使います。ダッシュボードに表示されたURLを開き、受け取ったコードをダッシュボードに貼り付けてください。

ダッシュボードを使えない場合はSSHでログインしてください。Codexでは`sudo -Hu soulstream /usr/local/bin/codex login --device-auth`を実行します。Antigravityでは`soulstream`として`~/.local/bin/agy`を実行し、`/exit`で終了します。SSHログイン後、5分以内にプリセットが更新されます。インストールの完了時には手動更新用のコマンドも表示します。ClaudeにはSSHログインの手順がありません。

既定のパスワードモードでは、両方のサービスが`127.0.0.1`でのみ接続を受け付けます。SSHで両方のポートを転送して、手元でダッシュボードとatomを開いてください。

```bash
ssh -L 127.0.0.1:5200:127.0.0.1:5200 -L 127.0.0.1:4200:127.0.0.1:4200 <user>@<server>
```

手元のコンピューターでポート5200または4200をすでに使っている場合は、別のローカルポートでトンネルを開いてください（例：`-L 127.0.0.1:15200:127.0.0.1:5200 -L 127.0.0.1:14200:127.0.0.1:4200`）。`--public-url http://127.0.0.1:15200 --atom-public-url http://127.0.0.1:14200`を付けてインストールコマンドを再実行してください。

Soulstreamを`http://127.0.0.1:5200`、atomを`http://127.0.0.1:4200`で開き、同じ管理者パスワードを使ってログインしてください。インストール中に入力したか、生成後に一度だけ端末に表示されたパスワードを使います。非対話でインストールした場合や後で確認する場合は、サーバー上で`sudo cat /home/soulstream/soulstream/.admin-password`を実行してください。ダッシュボードのツールバーで**atomを開く**を選ぶと、**設定 → ランタイム設定 → Atom**の**公開URL**でatomが新しいタブで開きます。

新しいブラウザーでは、ダッシュボードは既定でアシスタント用の常駐セッション画面（`/persistent`）を開きます。**設定 → 画面と文字**で変更できます。インストーラーは**設定 → ランタイム設定 → オーケストレーター**で**永続セッションブートストラップ**を有効にするので、最初のコーディングエージェントを接続すると、ダッシュボードが既定のエージェントセットのPASエージェントであるソ・ソヨン(PAS)（`seosoyoung-pas`）で既定の常駐セッションを1つ作成して開きます。

<a id="updating"></a>
### 更新

同じ1行コマンドを再実行してください。`--ref`と`--atom-ref`を省略すると、両方のリポジトリが検証済みチャンネルの最新の`origin/beta`コミットに移ります。`--backends`を省略すると、保存済みのバックエンド設定を引き継ぎます。既存のインストールにatomがなければ、同じコマンドで追加します。

インストーラーはサービス停止前に両リポジトリを確認します。未コミットの変更、Gitリポジトリでないディレクトリー、解決できないリビジョン、`origin`にないローカルコミット、atom対応前のSoulstreamリビジョン、更新先の祖先でない現在の`HEAD`（`beta`より進んでいる`main`からのインストールを含む）、または対象リビジョンの`install/install.sh`と実行中のインストーラーの不一致を検出すると、サービスを止めずに中断します。既存の環境では、パッケージ、Node.js、CLIを変更する前に、2つの祖先関係の確認とインストーラーの比較を行います。`main`からインストールしたサーバーは、`beta`が追いつくまで`main`のインストーラーと`--ref main --atom-ref main`を使ってください。この2種類の確認は、`--ref`と`--atom-ref`を省略した場合に限ります。Gitの追跡対象外のインストールファイル（設定ファイルと`.env`）は更新を妨げません。

更新では、シークレット、既存の管理者パスワード（入力を求めずにランタイム設定の**ダッシュボード管理者パスワード**を先に読み取り、その値が空なら`/home/soulstream/soulstream/.admin-password`を読み取る）、両方のデータベース（`soulstream`と`atom`）、既存のワークスペース、インストーラーが管理しない`.env`の行、編集した設定ファイルを保持します。管理対象でも編集済みなら変更を加えず、隣に新しい既定ファイル`<file>.installer-new`を書き出します。完了時に`Configuration:`の下に表示します（[管理対象の設定ファイル](configuration.md#files-the-linux-installer-manages)）。

確認が済むと、`soulstream-worker`、`soulstream-orch`、`soulstream-atom`を停止し、ソースのチェックアウト、ビルド、移行を行ってから再起動します。最後に両リポジトリの更新前と更新後のリビジョンを表示します。サービスを停止した後で失敗すると、3つとも停止したままになり、`/home/soulstream/soulstream/.local/install-state.json`に失敗した手順とリビジョンが記録されます。原因を直して再実行してください。チェックアウトしたリビジョンとデータベースの復元は手動です。追加だけでは済まないスキーマ変更の前に`soulstream`を、移行のたびに空でない`atom`データベースをダンプします。保存先は`/home/soulstream/soulstream/.local/backups/`です（パーミッションは`0600`、データベースごとに最新3件）。失敗した更新を再実行する間は、その更新で最初に作った`atom`バックアップを使い、新しいダンプは取りません。失敗時の出力と`install-state.json`（`backups`）に、保存先と復元コマンドが表示されます。復元するのは新しいリビジョンを破棄するときだけです。サービスを停止したまま互換性のあるリビジョンをチェックアウトし、`root`シェルから空のデータベースに復元してください。

<a id="changing-the-administrator-password"></a>
### 管理者パスワードの変更

Soulstreamダッシュボードとatomで共有する管理者パスワードを変更し、`/home/soulstream/soulstream/.admin-password`も合わせるには、対話型SSHセッションで同じ1行インストールコマンドに`--set-admin-password`を付けて再実行してください。非対話で変更する場合は`--admin-password-file <path>`を指定してください。`--backends`を省略すると、保存済みの設定が維持されます。Tailscaleモードの場合は`--tailscale`も指定します。

```bash
bash -c 'set -euo pipefail; tmp=$(mktemp); trap "rm -f \"$tmp\"" EXIT; curl -fsSL https://raw.githubusercontent.com/eiaserinnys/soulstream/beta/install/install.sh -o "$tmp"; bash "$tmp" --set-admin-password'
```

rootが所有する`0600`のファイルから、非対話で変更する手順です。

```bash
bash -c 'set -euo pipefail; tmp=$(mktemp); trap "rm -f \"$tmp\"" EXIT; curl -fsSL https://raw.githubusercontent.com/eiaserinnys/soulstream/beta/install/install.sh -o "$tmp"; bash "$tmp" --admin-password-file /root/.soulstream-pass'
```

`--ref`と`--atom-ref`を指定しない場合、このコマンドはサーバーを`beta`チャンネルの最新の検証済みバージョンにも更新します。新しいパスワードはダッシュボードとatomにすぐ適用されます。インストーラーは停止前にパスワードを検証します。サービスを停止したら、まず`/home/soulstream/soulstream/.admin-password`に書き込み、`/home/soulstream/atom/.env`を更新して`soulstream-atom`を再起動し、atomのシードにアクセスできるか確認します。パスワードモードでは続けて**ダッシュボード管理者パスワード**のランタイム設定を更新し、`soulstream-orch`を再起動してダッシュボードのログインを確認します。後の手順で失敗した場合はインストーラーを再実行してください。`.admin-password`から新しいパスワードを読み直し、残りのファイルを更新します。**設定 → ランタイム設定 → 認証境界**で**ダッシュボード管理者パスワード**を変更して`soulstream-orch`を再起動すると、ダッシュボードのパスワードだけが変わります。次にインストーラーを実行すると、その値が`.admin-password`とatomにも適用されます。atomのパスワードファイルを手で編集しないでください。

<a id="tailscale-serve"></a>
### Tailscale Serve

許可されたTailscaleアカウントでパスワードなしでSoulstreamにアクセスするには、インストールコマンドに`--tailscale`を追加してください。tailnetでMagicDNSとHTTPSを有効にします。ログインURLが表示されたら10分以内に承認してください。接続済みのデバイスは承認を省略します。

```bash
bash -c 'set -euo pipefail; tmp=$(mktemp); trap "rm -f \"$tmp\"" EXIT; curl -fsSL https://raw.githubusercontent.com/eiaserinnys/soulstream/beta/install/install.sh -o "$tmp"; bash "$tmp" --tailscale --tailscale-user owner@example.com'
```

`bash install/install.sh`のようにローカルファイルを使う場合は、`--ref`と`--atom-ref`も指定してください。省略時は、ローカルファイルと`origin/beta`の`install/install.sh`が異なるとインストーラーが中断します。

個人用デバイスで`--tailscale-user`を省略した場合は、そのデバイスのアカウントを使います。タグ付きデバイスでは指定が必須です。認証キーを使う場合は、プロセス引数にキーが出ないよう、ファイルに保存して`--tailscale-auth-key-file <path>`で指定してください。インストール後、許可されたアカウントでログインしたtailnet内のデバイスから、表示されたHTTPS URLを開いてください。サーバーのローカルプロセスは認証用のヘッダーを偽装できるため、ホスト上では信頼できるプロセスだけを実行してください。

atomは同じホストの`:8443`（`https://<MagicDNS-name>:8443`）で開きます。インストール時の管理者パスワードでログインしてください。パスワードは`/home/soulstream/soulstream/.admin-password`に保存され、`sudo cat`で確認できます。

パスワードモードに戻すには、`--tailscale`を外してインストールコマンドを再実行してください。Serve経由のアクセスを解除してデバイスを切断するには、`tailscale serve reset && tailscale logout`を実行してください。

<a id="uninstalling"></a>
### アンインストール

Soulstreamをインストールした専用サーバーで、`root`としてアンインストーラーを実行してください。

```bash
bash -c 'set -euo pipefail; tmp=$(mktemp); trap "rm -f \"$tmp\"" EXIT; curl -fsSL https://raw.githubusercontent.com/eiaserinnys/soulstream/beta/install/uninstall.sh -o "$tmp"; bash "$tmp"'
```

非対話で実行する場合は、内側のコマンドに`--yes`を指定してください。

```bash
bash -c 'set -euo pipefail; tmp=$(mktemp); trap "rm -f \"$tmp\"" EXIT; curl -fsSL https://raw.githubusercontent.com/eiaserinnys/soulstream/beta/install/uninstall.sh -o "$tmp"; bash "$tmp" --yes'
```

アンインストーラーは変更前にサーバーを調べ、見つけた項目を表示し、`/dev/tty`で一度だけ確認を求めます。対話端末がなく、`--yes`も省略した場合は、変更を加えず終了します。削除が済んだ環境で再実行すると、`Nothing to uninstall.`と表示して`0`で終了します。

データを残す場合は、アンインストール前に両データベースをエクスポートし、ワークスペースを`/home/soulstream`の外に保存してください。

```bash
sudo -u postgres pg_dump -Fc soulstream > /root/soulstream.pgdump && sudo -u postgres pg_dump -Fc atom > /root/atom.pgdump && tar -czf /root/soulstream-workspace.tar.gz -C /home/soulstream workspace
```

Linuxインストーラーは専用サーバーを前提としています。削除を承認すると、次の名前のリソースを削除します。

- `soulstream-worker.service`、`soulstream-orch.service`、`soulstream-atom.service`、残っている`soulstream`プロセス、`soulstream`ユーザーのcrontab。
- PostgreSQLの`soulstream`と`atom`データベース（セッション履歴、フォルダー、カード、ページ、atomの文書）。別のデータベースのオブジェクトがこのロールに依存していない場合は、`soulstream`ロールも削除します。
- `soulstream`システムユーザーと`/home/soulstream`全体（作業ファイル、Gitの作業ツリー、`/home/soulstream/soulstream/.local/backups`にあるデータベースの自動バックアップ、管理者パスワード、ユーザー単位でインストールしたCLI、Claude、Codex、Antigravityの保存済みログイン情報）。
- インストールログ`/var/log/soulstream-install.log`。

Tailscaleがインストールされている場合、アンインストーラーは`tailscale serve status --json`を確認します。HTTPSポート`443`と`8443`の`/`ルートがそれぞれSoulstream（`http://127.0.0.1:5200`）とatom（`http://127.0.0.1:4200`）をプロキシしている場合に限り、そのルートを無効にします。その後、Serveの状態をもう一度確認します。同じポートのほかのパスと、ほかのすべてのポートは維持します。

`/usr/local`のグローバルツールのうち、`@openai/codex`、Corepackのシム（`pnpm`、`pnpx`、`yarn`、`yarnpkg`）、Node.jsは、`/etc/soulstream/install-receipt.json`にインストーラーが追加したと記録されている場合に限り削除します。Node.jsとCorepackのシムを削除するには、`/usr/local/bin/node --version`が記録と一致し、`/usr/local/lib/node_modules`にほかのグローバルnpmパッケージが存在しないことも必要です。条件を満たさないツールは残し、最後に一覧に表示します。すべての手順が成功すると、`/etc/soulstream/install-receipt.json`も削除します。

OSの`apt`パッケージ（`postgresql-17`、`git`、`tmux`など）、インストール前から存在するかインストール記録がないツール、Tailscaleパッケージとデバイスのログインは保持します。サーバーをtailnetからも切断する場合は、`tailscale logout`を実行してください。

いずれかのSoulstreamサービスを停止できないか、停止を確認できない場合、アンインストーラーはプロセス、データベース、`/usr/local`のツール、`soulstream`ユーザー、`/home/soulstream`の削除を省略し、失敗を報告します。残っている`soulstream`プロセスが終了しない場合は、ユーザーと`/home/soulstream`の削除を省略します。ある手順に失敗しても、それに依存しない手順は続行します。最後に失敗した項目を一覧表示し、`/etc/soulstream/install-receipt.json`を残して終了コード`1`を返します。先に`/usr/local`で削除が失敗した場合は、`/usr/local/bin/node`も残します。原因を直して再実行し、削除を完了してください。

<a id="security-and-permissions"></a>
## セキュリティと権限

Linuxインストーラーは、事前の承認なしでコーディングエージェントがサーバー上のファイルを編集し、コマンドを実行できる環境をセットアップします。インストールの前に以下をお読みください。

<a id="accounts-and-network-access"></a>
### アカウントとネットワークアクセス

- 3つのサービスの実行ユーザーは`soulstream`です。サービスの実行に`root`権限は不要です。
- オーケストレーター（ポート`5200`）、ワーカー（`4205`）、atom（`4200`）は`127.0.0.1`でのみ接続を受け付けます。インストーラーはファイアウォールを設定しないため、サーバーのほかのサービスには既存のネットワークルールが適用されます。
- 既定のパスワードモードでは、ダッシュボードとatomが共通の管理者パスワードを求めます。ワーカーのMCPエンドポイントには`Authorization: Bearer`トークンが必要です。インストーラーは**設定 → ランタイム設定 → ノードの既定値**で**MCP認証必須**を有効にします。
- `soulstream`ユーザーは、グループのオプションを付けずに`useradd -m -d /home/soulstream -s /bin/bash soulstream`で作成します。`sudo`グループへの追加やsudoersへの登録は行いません。
- `/root/.ssh/authorized_keys`が存在し、`soulstream`ユーザーに`authorized_keys`がなければ、インストーラーはそのファイルを`/home/soulstream/.ssh/authorized_keys`にコピーします。`root`にログインできるすべてのキーが`soulstream`にもログインできるようになります。

<a id="what-agents-can-do"></a>
### エージェントができること

インストールされたワーカーでは、**設定 → ランタイム設定**のローカルノードの**セッション分離モード**が`off`のため、セッションは分離せずに実行されます。このガイドでは分離を有効にする方法を説明しません。各バックエンドは次の設定で承認を求めずに動作します。

- **Claude**の権限モードは既定で`bypassPermissions`です。SDKオプション`allowDangerouslySkipPermissions`が設定されます。エージェントプロファイルの`claude_permission_mode`で変更できます。インストーラーはこの値を設定しません。
- **Codex**はアプリサーバーアダプターで実行されます。スレッドは`approvalPolicy: "never"`と`sandbox: "danger-full-access"`で開始し、ターンは`sandboxPolicy: { type: "dangerFullAccess" }`を使います。
- **Antigravity**の`agy`は`--dangerously-skip-permissions`で起動します。

エージェントは`soulstream`アカウントでアクセスできる範囲で、ファイルを編集し、コマンドを実行できます。インストーラーがサービス用に作ったファイルは`soulstream`ユーザーが所有するため、エージェントも読めます。`0600`はほかのユーザーからのアクセスを制限します。

- `/home/soulstream/soulstream/.env.orch`と`.env.soul-server-ts`（`0600`）には、データベースのパスワードとサービスのBearerトークン、インストーラーが作成したワーカーのローカルMCP認可値が入ります。JWTシークレットや管理者パスワードをはじめとするその他のシークレットは、PostgreSQLの中央ランタイム設定に保存します。
- `/home/soulstream/atom/.env`（`0600`）には、atomのデータベースURLとJWTシークレット、管理者パスワードが入ります。
- `/home/soulstream/soulstream/.admin-password`と`.atom-api-key`（`0600`）。
- `/home/soulstream/soulstream/.local/backups/`（ディレクトリーは`0700`、ダンプは`0600`）にある更新時のダンプには、セッション履歴、カード、atomの文書が含まれます。
- `/home/soulstream`の下に保存されたClaude、Codex、Antigravityのログイン情報。

ほかのデータがない専用サーバーかVMにインストールし、エージェントに渡せる認証情報だけを置いてください。

<a id="requirements"></a>
## 動作要件

- **Node.js** 24以降（`>=24`）。
- **pnpm** `10.32.1`（`corepack enable`で管理）。
- **PostgreSQL**は`orch-server-ts`が正本データを保存するために必要です。実行ワーカー（`soul-server-ts`）はPostgreSQLに接続しません。
- **Python** 3.11以降（Windowsのワーカーインストーラーが確認します）。

<a id="windows-full-installer"></a>
## Windowsのフルインストーラー

PowerShellインストーラー（[`install/install-windows.ps1`](../../install/install-windows.ps1)）は、オーケストレーター、ローカルワーカー、atom、ダッシュボードを1台のWindowsマシンに直接インストールします。DockerやWSLは不要です。x64版のWindows 10または11でPowerShellを管理者として起動してください。Windows PowerShell 5.1とPowerShell 7のどちらも使えます。実行ポリシーに制限はありません。RAM約4 GBとディスク約10 GBの空きを確保してください。

```powershell
irm https://raw.githubusercontent.com/eiaserinnys/soulstream/beta/install/install-windows.ps1 | iex
```

オプションを渡す場合は、スクリプトブロックとして実行してください。

```powershell
& ([scriptblock]::Create((irm 'https://raw.githubusercontent.com/eiaserinnys/soulstream/beta/install/install-windows.ps1'))) -WorkerPort 4305
```

`-Ref`と`-AtomRef`を省略すると、Soulstreamとatomはいずれも検証済みの`origin/beta`ブランチからインストールされます。最新の開発コミットを使うには、`-Ref main -AtomRef main`を指定してください。

| パラメーター | 既定値 | 説明 |
| --- | --- | --- |
| `-InstallRoot` | `%LOCALAPPDATA%\SoulstreamServer` | インストールフォルダー。空でなく、このインストーラーが作ったフォルダーでもない場合は中断します |
| `-WorkerPort` | `4205` | ワーカーポート。内部MCPポートはその次の番号です |
| `-Backends` | `claude,codex` | セットアップするコーディングエージェント。WindowsはAntigravityに対応していません |
| `-PublicUrl`、`-AtomPublicUrl` | `http://127.0.0.1:5200`、`http://127.0.0.1:4200` | リバースプロキシなど、既定とは異なるアドレスでダッシュボードとatomを開く場合に指定します。それぞれパスを含まない`http://`または`https://`のオリジンです。サーバーは引き続き`5200`と`4200`で接続を受け付けます |
| `-Ref`、`-AtomRef` | `beta` | Soulstreamとatomのブランチ、タグまたはコミット |
| `-PostgresPassword` | なし | PostgreSQL 17のスーパーユーザーパスワード。既存のサービスがあればこの値でサインインします。インストーラーがPostgreSQLをインストールする場合はこの値を設定します（1行の印字可能なASCII文字のみ。それ以外はインストールを始める前に中断します）。省略するとランダムなパスワードを生成します |
| `-AdminPasswordFile` | なし | 管理者パスワードを記載した1行のファイル。省略するとパスワードを生成します |
| `-Lang` | 保存済みまたは検出した言語 | フルインストールで使う[インストール言語](#installer-language) |
| `-NonInteractive` | 無効 | 入力の確認を行いません |

次の項目をインストールします。

- `winget`で不足しているツールをインストールします。対象はNode.js 24以上26未満（ない場合はNode.js 24をインストール）、Git、Python 3.11以降、pnpm `10.32.1`です。
- PostgreSQL 17。既存の`postgresql-x64-17`サービスがあれば使い、自動起動を設定します。なければ`localhost`でのみ接続を受け付ける構成でインストールし、スーパーユーザーパスワードを`<InstallRoot>\.postgres-superuser-password`に保存します。パスワードは`winget`のコマンドラインではなく一時ファイルでPostgreSQLインストーラーに渡し、`<InstallRoot>\logs`のインストーラーログの控えでは伏せ字にします。`-PostgresPassword`なしで既存の環境に再インストールすると、このファイル、次に`%USERPROFILE%\.soulstream-postgres-superuser-password`（下のアンインストール参照）の順でパスワードを読み取ります。
- `soulstream`と`atom`データベース、および`soulstream`ロール。
- `<InstallRoot>\soulstream`と`<InstallRoot>\atom`に、ソースからビルドしたSoulstreamとatom。エージェントのワークスペースは`<InstallRoot>\workspace`です。
- 選択済みで未インストールのClaude Code CLI（公式Windowsインストーラー）とCodex CLI（`npm install -g @openai/codex`）。既存のCLIとユーザーフォルダー内の設定は保持します。Claudeのインストーラーは`claude.exe`を`%USERPROFILE%\.local\bin`に配置します。この場所を`PATH`に追加せず、ユーザーの`PATH`も変更しません。ワーカーはこの場所でCLIを探します。選択したCLIがまだ見つからなければ、インストールを中断し、CLIをインストールする方法か`-Backends`から除く方法を表示します。
- `<InstallRoot>\venv`の[Haniel](https://github.com/eiaserinnys/haniel)。atom（`4200`）、オーケストレーター（`5200`）、ワーカーを3つのサービスとして実行します。すべて`127.0.0.1`でのみ接続を受け付けます。ポートが使われていたら、使用中のプログラムを表示して中断します。

インストールが終わったら、`http://127.0.0.1:5200`を開いて管理者パスワードでログインしてください。パスワードは画面に表示せず、インストーラーが保存先のファイル`<InstallRoot>\soulstream\.admin-password`のパスを知らせます。atomは`http://127.0.0.1:4200`で開き、同じパスワードでログインします。atomダッシュボードのビルドが失敗した場合、atomのAPIは引き続き使えます。Soulstreamダッシュボードではatomのリンクを隠し、インストーラーはNotesにその旨を表示します。

SoulstreamはClaudeとCodexのログイン情報を`<InstallRoot>\agent-home`に個別に保存するため、ユーザーのClaude Code CLIやCodex CLIのログインはそのまま使えます。インストール後にダッシュボードで一度ログインしてください。コーディングエージェントを接続するには、**設定 → AI接続と使用量**を開いてください。Claudeでは行を展開して**アカウント追加**を選びます。Codexではダッシュボードに表示されたURLを開いてワンタイムコードを入力します。

SoulstreamはWindowsログオン時に、`SoulstreamServer`というスケジュールタスクから起動します。Windowsのパスワードは保存しないので、タスクはログオンしている間だけ実行されます。インストーラーはタスクをすぐに開始します。そのセッションでタスクが開始しない場合は、その旨を表示してSoulstreamを直接起動します。次回のログオン時からタスクが起動を引き継ぎます。

同じコマンドを再実行すると再ビルドします。シークレット、管理者パスワード、データベースを保持し、設定を書き直してサービスを再起動します。`-PublicUrl`または`-AtomPublicUrl`を指定しなければ、ダッシュボードで変更した値を含め、ランタイム設定に保存された公開アドレス（**設定 → ランタイム設定 → 認証境界**の**Soulstream公開URL**と**CORS許可オリジン**、**設定 → ランタイム設定 → Atom**の**公開URL**）とatomの`FRONTEND_URL`を維持します。`config\`内で編集したファイルは保持し、隣に新しい版を`.installer-new`として書き出します。既存のデータベースのバージョンがインストールするバージョンより古いと、データベースを更新せずに中断して理由を表示します。

Windowsではセッションを隔離せず、ワーカープロセス内で実行します。AntigravityとTailscaleには対応していません。

アンインストールするには、管理者権限のPowerShellで次のコマンドを実行してください。別のフォルダーにインストールした場合は`-InstallRoot <folder>`を追加してください。インストーラーが導入したPostgreSQLでない場合は`-PostgresPassword <password>`を指定します。必要なパスワードが渡されなければ、入力を求めます。

```powershell
& ([scriptblock]::Create((irm 'https://raw.githubusercontent.com/eiaserinnys/soulstream/beta/install/uninstall-windows.ps1')))
```

アンインストーラーはタスクと関連プロセスを停止して削除した後、`soulstream`と`atom`データベース、`soulstream`ロール、インストールフォルダーを削除します。PostgreSQLとコーディングエージェントのCLIは保持します。フォルダーを削除する前に、PostgreSQLのスーパーユーザーパスワードのファイルを`%USERPROFILE%\.soulstream-postgres-superuser-password`（現在のユーザーのみ読み取り可）に移し、パスワードではなくこのパスだけを表示します。次回のインストールはここから読み取ります。アンインストーラーは`.soulstream-windows-install`のマーカーファイルがあるフォルダーだけを対象にするので、`%LOCALAPPDATA%\Soulstream`のSoulstreamデスクトップアプリは保持されます。

ログは`<InstallRoot>\logs`にあります。`haniel.log`、`haniel.out.log`、`haniel.err.log`、サービス別のログ（`atom.log`、`orch.log`、`worker.log`）です。手順に失敗すると、関連ログの末尾を表示します。

<a id="windows-worker-installer"></a>
## Windowsのワーカーインストーラー

PowerShellインストーラー（[`install/install.ps1`](../../install/install.ps1)）は、Windowsの`soul-server-ts`ワーカーを既存のリモート`orch-server-ts`制御プレーンに登録します。このスクリプトが実行するのはワーカーのセットアップです。オーケストレーターのインストールとデータベース移行はリモート側で管理します。

スクリプトは事前にPython 3.11以降とNode.js 24以降を確認します。Claude Code CLI、[Haniel](https://github.com/eiaserinnys/haniel)、pnpm `10.32.1`がなければインストールします。`haniel.yaml`と`.env.soul-server-ts`を生成し、`soul-server-ts`をビルドしてワーカーサービスを起動します。

対話型インストールでは次を実行してください。

```powershell
irm https://raw.githubusercontent.com/eiaserinnys/soulstream/main/install/install.ps1 | iex
```

非対話でインストールする場合は次を実行してください。

```powershell
& ([scriptblock]::Create((irm 'https://raw.githubusercontent.com/eiaserinnys/soulstream/main/install/install.ps1'))) `
  -NonInteractive `
  -UpstreamUrl $env:SOULSTREAM_UPSTREAM_URL `
  -AuthBearerToken $env:SOULSTREAM_AUTH_BEARER_TOKEN
```

インストーラーの既定値とオプションです。

- 既定のインストール先（`-InstallDir`）は`%USERPROFILE%\soulstream`です。
- 既定のエージェントのワークスペース（`-WorkspaceDir`）は`%USERPROFILE%\workspace`です。
- 既定のワーカーポート（`-Port`）は`3105`です。
- `-NonInteractive`モードでは、`-UpstreamUrl`（リモートオーケストレーターのWebSocket URL）と`-AuthBearerToken`（共有サービストークン）が必須です。
- Hanielの自動適用は既定で無効です。新しいコミットを検出すると承認を求め、承認後に取得してサービスを再起動します。

<a id="running-from-source"></a>
## ソースから実行する

ワークスペースのコマンドはすべてリポジトリルートで実行してください。

1. Corepackを有効にして、依存関係をインストールします。

```bash
corepack enable
pnpm install --frozen-lockfile
```

2. サービスの起動後、ダッシュボード設定でエージェントプロファイルを構成します。

3. ワーカー用の`.env.soul-server-ts`をリポジトリルートに作成します。ビルド前に用意してください。ビルドはこのファイルのフィンガープリントをリリースマニフェストに記録します。ファイルが一致しなくなると、ワーカーは`release manifest mismatch: deployment_env_identity`を表示して起動を中断します。

```dotenv
SOULSTREAM_NODE_ID=local-worker
SOULSTREAM_UPSTREAM_URL=ws://127.0.0.1:5200/ws/node
EVENT_OUTBOX_DIR=.local/event-outbox
HOST=127.0.0.1
PORT=4205
MCP_INTERNAL_PORT=4206
ENVIRONMENT=development
```

4. 現行のTypeScriptパッケージをビルドします。

```bash
pnpm --dir unified-dashboard build
pnpm --dir orch-server-ts build
pnpm --dir soul-server-ts build
```

`.env.soul-server-ts`を後で編集した場合や、新しいコミットを取り込んだ場合は、ワーカーを起動する前に`pnpm --dir soul-server-ts build`をもう一度実行してください。

<a id="fresh-database-initialization"></a>
## 新規データベースの初期化

`orch-server-ts`を起動する前に、空の新規PostgreSQLデータベースを一度初期化してください。`fresh-install`コマンドは、最新の状態のデータベースも検証します。既存のデータベースにHanielのリリース経路で適用すべき移行が残っていると、コマンドは処理を中断します。

```bash
export DATABASE_URL=postgresql://user:password@127.0.0.1:5432/soulstream
SOULSTREAM_RELEASE_ID=local-1 node packages/db-schema/scripts/migrate.mjs fresh-install
```

`SOULSTREAM_RELEASE_ID`はこのインストールのリリース名です。空でない任意の値を指定してください。指定を省略するとコマンドは失敗します。コマンドはJSON形式の結果を1行表示します。リポジトリルートに、Gitの追跡対象外の`.haniel/`フォルダー（データベースのバックアップ履歴）が残ることがあります。

オーケストレーターを起動する前に、ランタイム設定で公開URLとダッシュボードディレクトリを指定します。上の`fresh-install`コマンドを実行したシェルでは`DATABASE_URL`が設定されています。

```bash
DATABASE_URL="$DATABASE_URL" corepack pnpm --dir orch-server-ts runtime-config:recover \
  --set authBoundary.soulstreamPublicUrl=http://127.0.0.1:5200 \
  --set orchestrator.dashboardDir="$PWD/unified-dashboard/dist"
```

オーケストレーターを起動します。

```bash
ENVIRONMENT=development \
HOST=127.0.0.1 \
PORT=5200 \
DATABASE_URL="$DATABASE_URL" \
pnpm --dir orch-server-ts start
```

**設定 → ランタイム設定**の**Claude OAuth**には、任意のOAuth**クライアントID**と**コールバックURL**があります。両方を空にすると、ブラウザーからClaudeアカウントを接続する機能だけが無効になり、オーケストレーターとほかの機能は動作します。OAuthアプリケーションがある場合は、そこに両方を設定し、そのアプリケーションにコールバックURL（例：`http://127.0.0.1:5200/api/nodes/claude-auth/callback`）を登録してください。

**設定 → ランタイム設定 → オーケストレーター**の**ダッシュボードディレクトリ**が空の場合、オーケストレーターはダッシュボードを提供せず、`GET /`は`404`を返します。先にダッシュボードをビルドし（ステップ4）、**ダッシュボードディレクトリ**を`unified-dashboard/dist`に設定してください。

別の端末で、`.env.soul-server-ts`を読み込めるようリポジトリルートからワーカーを起動してください。

```bash
node soul-server-ts/dist/main.js
```

エージェントがワーカーのMCPサーバーを使えるようにするには、**設定 → ランタイム設定 → ノードの既定値**で**MCPを使用**を有効にして保存し、ワーカーを再起動してください。**MCPパス**の既定値は`/mcp`です。ほかのワーカー設定も**設定 → ランタイム設定**にあり、ワーカーを再起動すると適用されます。

ワーカーをバンドルせずに開発する場合は、次のコマンドも使えます。

```bash
pnpm --dir soul-server-ts dev
```

既定のローカルエンドポイントは以下のとおりです。

- Webダッシュボードは`http://127.0.0.1:5200/`です。
- オーケストレーターのヘルスチェックは`http://127.0.0.1:5200/api/health`です。`/health`はJSONを返しません。**ダッシュボードディレクトリ**を設定した場合、`/health`はダッシュボードページを返します。
- ワーカーのヘルスチェックは`http://127.0.0.1:4205/health`です。`source_commit`はビルド時にチェックアウトした`HEAD`です。`git pull`を実行しても、再ビルドするまでは以前のコミットを表示します。
- ノード内の内部MCPエンドポイントは`http://127.0.0.1:4206/mcp/internal`です。`127.0.0.1`で接続を受け付けます。ワーカーの公開リスナーにはMCPルートはありません。

<a id="dashboard-dev-server"></a>
## ダッシュボードの開発サーバー

`unified-dashboard`のVite開発サーバーを起動してホットモジュール置換を使うには、`VITE_API_BASE`に実行中のオーケストレーターを指定してください。この設定がないと開発サーバーは起動しません。

```bash
VITE_API_BASE=http://localhost:5200 pnpm --dir unified-dashboard dev
```

`vite preview`はビルド済みの`dist/`を静的にプレビューするため、`VITE_API_BASE`を省略して起動できます。`/api`と`/cogito`をオーケストレーターにプロキシする場合にだけ指定してください。

<a id="mobile-app-dev-start"></a>
## モバイルアプリの開発サーバーを起動する

`soul-app`はpnpmワークスペースとは独立したExpoパッケージです。`npm --prefix soul-app`で依存関係をインストールし、Expo開発サーバーを起動してください。

```bash
npm --prefix soul-app ci
npm --prefix soul-app start
```

プラットフォーム別のExpoスクリプトは[`soul-app/package.json`](../../soul-app/package.json)にあります。

```bash
npm --prefix soul-app run ios
npm --prefix soul-app run android
npm --prefix soul-app run web
```

<a id="if-an-install-or-update-fails"></a>
## インストールや更新に失敗した場合

失敗メッセージを読み、`journalctl -u soulstream-orch`、`journalctl -u soulstream-worker`、`journalctl -u soulstream-atom`のうち該当するコマンドでサービスのログを確認してください。インストーラーのログは`/var/log/soulstream-install.log`にあります。原因を直して同じコマンドを再実行してください。
