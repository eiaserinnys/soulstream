# 安装指南

[English](installation.md) | [한국어](installation.ko.md) | [日本語](installation.ja.md) | **简体中文**

本指南介绍 Linux 单行安装程序的用法，包括更新、Tailscale Serve 和卸载，也介绍 Windows 完整安装、Windows 工作进程安装以及如何从源码运行整套 Soulstream 服务。

<a id="installer-language"></a>
## 安装语言

首次安装时，可以通过 `install.sh` 的 `--lang <language>` 或 Windows 完整安装程序的 `-Lang <language>` 指定可用语言。语言代码为 `ko`、`en`、`ja` 和 `zh-Hans`。如果 atom 初始化状态已经保存了语言，安装程序就会沿用该语言。指定其他语言会中止安装。

如果没有保存或指定的语言，Windows 完整安装程序会用 `Get-UICulture` 读取 Windows 显示语言，再通过 `--ui-culture` 传给语言选择器。在 macOS 和 Linux 上，Shell 安装程序按 `LC_ALL`、`LC_MESSAGES`、`LANG` 的顺序检查，使用第一个非空值。

- 韩语区域设置选择 `ko`，日语区域设置选择 `ja`。
- `zh`、`zh-CN`、`zh-SG` 和 `zh-Hans` 等中文区域设置选择 `zh-Hans`。繁体中文区域设置 `zh-TW`、`zh-HK`、`zh-MO` 和 `zh-Hant` 选择 `en`。
- 其他区域设置及空值选择 `en`。检测到的语言如果尚未完成翻译，安装程序会先尝试 `en`，再尝试 `ko`。

在交互式终端中，如果安装程序自动检测语言且有多个可用语言，就会提示选择。按 Enter 接受提示中的默认语言。非交互式运行时会直接采用该默认值。

安装后，在**设置 → 外观与阅读 → 语言**中更改仪表盘的显示语言。设置会保存到你的账号中。atom 的初始指令和技能保留安装时的语言。

<a id="connecting-atom"></a>
## 连接 Atom

在 Linux 或 Windows 上首次执行完整安装时，如果 Atom 支持管理员密钥，安装程序会将 Soulstream 连接到 Atom。Soulstream 将管理员密钥保存在数据库中，初始状态下关闭自动同步。Soulstream 管理员可在**设置 → Atom**中映射文件夹并运行同步，也可在同一页面选择**断开连接**。更新会保留现有连接。如果更新时尚未连接，可前往**设置 → Atom**进行连接。

<a id="linux-one-line-installer"></a>
## Linux 单行安装程序

在全新的 Debian 13 (`x86_64`) 服务器上，以 `root` 身份运行安装程序。建议至少配备 2 vCPU、4 GB 内存和 40 GB 磁盘空间。安装程序会检查是否有至少 3.5 GiB 内存，以及 `/` 上是否有至少 20 GB 可用空间。

```bash
bash -c 'set -euo pipefail; (command -v curl >/dev/null 2>&1 && test -f /etc/ssl/certs/ca-certificates.crt) || (apt-get update && apt-get install -y curl ca-certificates); tmp=$(mktemp); trap "rm -f \"$tmp\"" EXIT; curl -fsSL https://raw.githubusercontent.com/eiaserinnys/soulstream/beta/install/install.sh -o "$tmp"; bash "$tmp"'
```

`--backends` 接受用逗号分隔的 `claude`、`codex`、`antigravity` 列表，默认值为 `claude,codex,antigravity`。默认常驻会话的智能体是默认智能体组中的 PAS 智能体 Seo Soyoung (PAS) (`seosoyoung-pas`)。省略 `--ref` 和 `--atom-ref` 时，Soulstream 和 atom 都从经过验证的 `origin/beta` 分支安装。要使用最新的开发提交，请用 `main` 上的 `install.sh` 替换 `beta` 的安装脚本，并同时传入 `--ref main --atom-ref main`。也可以用 `--ref <ref>` 固定 Soulstream 的版本，用 `--atom-ref <ref>` 固定 atom 的版本，参数接受分支、标签或提交。

Linux 安装程序默认下载 Antigravity CLI。在仪表盘中输入同意短语并接受条款之前，Antigravity 保持关闭。

`--worker-port <port>`（范围 1024 至 65534，默认 `4205`）用于更改工作进程的环回端口。MCP 端口是紧接着的下一个端口（默认为 `4206`）。如果同一台计算机上的其他 Soulstream 工作进程已占用 `4205`，例如在 WSL 中运行的工作进程，请使用此选项。重新运行安装程序时省略此选项会沿用上次的端口。

`--public-url <url>` 和 `--atom-public-url <url>` 设置浏览器打开仪表盘和 atom 时使用的地址，分别是**设置 → 运行时设置 → 认证边界**中的**Soulstream公开URL**和**设置 → 运行时设置 → Atom**中的**公开URL**。这两个选项仅适用于密码模式，不能与 `--tailscale` 一起使用。如果浏览器使用的地址与默认地址 `http://127.0.0.1:5200` 和 `http://127.0.0.1:4200` 不同，例如通过其他本机端口建立 SSH 隧道，或者使用自行配置的反向代理，请指定这两个地址。每个值都必须是没有路径的 `http://` 或 `https://` 源，例如 `http://127.0.0.1:15200`。在密码模式下重新运行时，安装程序会保留运行时设置中已保存的地址，包括你在仪表盘中改过的值。在 Tailscale 模式下，每次运行都会根据当前的 tailnet 名称重新写入地址。保存的值将在服务重启后生效。

Soulstream 仪表盘和 atom 共用管理员密码。

- 首次安装时，如果 `stdin` 是终端且能打开 `/dev/tty`，安装程序会在安装软件包前要求输入两次管理员密码。在第一次提示时按 Enter，安装程序会随机生成 24 位十六进制密码，完成安装时在终端显示一次。密码不会写入 `/var/log/soulstream-install.log`。
- `--admin-password-file <path>` 从单行文件读取管理员密码，首次安装和更新时均可使用，无需交互。为避免密码出现在 `ps` 中，命令行只接受文件路径。
- `--set-admin-password` 即使已有密码，也会通过 `/dev/tty` 要求输入新的管理员密码。按 Enter 可生成新密码。
- 首次安装时，如果没有指定密码选项，且 `stdin` 不是终端或无法打开 `/dev/tty`，安装程序会直接生成随机密码，保存到 `/home/soulstream/soulstream/.admin-password`，权限为 `0600`，并在结束时显示 `sudo cat` 命令。无人值守运行如果继承了伪终端，可追加 `</dev/null` 跳过提示。
- 密码必须是单行的 8 至 128 个可打印 ASCII 字符。首尾不能有空格，也不能包含 `#`、`\`、`'`、`"` 或 `` ` ``。Soulstream 和 atom 都会原样保留中间的空格和其他 ASCII 符号，包括 `$`、`!`、`@`、`%`、`^`、`&`、`*`、`=`、`;` 和 `:`。

安装程序会在一台服务器上配置以下各项。

- Soulstream 的仪表盘、编排服务器和工作进程。
- 存放指令和技能的知识树 atom（`/home/soulstream/atom`，环回端口 `4200`），以及它专用的 PostgreSQL 数据库和 API 密钥。
- atom 中的初始指令和技能。
- 为每个所选后端创建默认智能体 (`claude-default`、`codex-default`、`antigravity-default`)。它们是可在仪表盘设置中编辑的中央智能体配置。重新运行时保留已有配置，无论是否存在旧的本地配置文件。此外，还会创建与默认指令配套的默认智能体组。列表和条件请参阅 [Default agents created by the installers](configuration.md#default-agents-created-by-the-installers)。
- 启用并启动三个 systemd 服务 `soulstream-atom.service`、`soulstream-orch.service` 和 `soulstream-worker.service`。

安装程序会安装所需软件包、创建 `soulstream` 用户，配置 Node.js、所选的 CLI 和 PostgreSQL，并克隆 Soulstream 和 atom 仓库。它会构建并启动 atom，签发 API 密钥并加载初始指令。随后配置和构建 Soulstream，初始化数据库架构，并用 systemd 启动服务。最后创建本地工作区文件夹，检查服务连接和认证。安装日志位于 `/var/log/soulstream-install.log`。

初始指令只在首次安装且 atom 树为空时加载一次。重新运行或更新会保留你在 atom 中编辑过的指令，已有安装也不会收到新加入的初始条目。`Atom instructions:` 下的警告说明了以下情况。

- atom 树已存在，因此跳过初始指令的加载。
- 某张初始卡片在创建后发生过变更，因此保留该卡片。
- 配置引用的节点（例如技能目录）已从 atom 中删除，因此清空相应的链接。
- `config/.atom-seed-map.json` 中的条目不是有效的 UUID，因此忽略该条目 (`atom seed map: ignored invalid value`)。

安装结束前，安装程序会刷新模型预设状态，最多尝试 6 次。每次请求最多用时 60 秒，重试间隔为 10 秒。刷新失败时，安装仍会继续。

安装后，在仪表盘中打开**设置 → AI 连接与用量**，即可连接 Claude、Codex 和 Antigravity，无需在服务器上运行命令。该节点的模型预设会立即刷新。

- **Claude** 使用安装程序启用的账号池。账号数可以为 0。展开 Claude 所在的行，选择**添加账号**。账号池存储尚未建立时，工作进程每次启动都会尝试导入现有的 `~/.claude/.credentials.json`。如果账号身份验证失败，就跳过导入。
- **Codex** 使用设备代码认证。打开仪表盘显示的网址，输入一次性代码。如果仪表盘提示设备代码认证已关闭，请在 ChatGPT 设置的安全部分开启后重试。
- **Antigravity** 使用 Google 认证。打开仪表盘显示的网址，再把收到的代码粘贴到仪表盘。

如果用不了仪表盘，请通过 SSH 登录。Codex 运行 `sudo -Hu soulstream /usr/local/bin/codex login --device-auth`。Antigravity 以 `soulstream` 用户身份运行 `~/.local/bin/agy`，再用 `/exit` 退出。通过 SSH 登录后，预设会在 5 分钟内更新。安装结束时也会显示手动刷新命令。Claude 没有通过 SSH 登录的流程。

在默认密码模式下，两个服务只监听 `127.0.0.1`。通过 SSH 转发两个端口，在本机打开仪表盘和 atom。

```bash
ssh -L 127.0.0.1:5200:127.0.0.1:5200 -L 127.0.0.1:4200:127.0.0.1:4200 <user>@<server>
```

如果本机的 5200 或 4200 端口已被占用，请在其他本机端口上开设隧道，例如 `-L 127.0.0.1:15200:127.0.0.1:5200 -L 127.0.0.1:14200:127.0.0.1:4200`，然后带上 `--public-url http://127.0.0.1:15200 --atom-public-url http://127.0.0.1:14200` 重新运行安装命令。

在 `http://127.0.0.1:5200` 打开 Soulstream，在 `http://127.0.0.1:4200` 打开 atom，两处都使用同一管理员密码。使用安装时输入的密码，或者在终端上显示过一次的生成密码。如果是非交互式安装，或之后需要查看密码，请在服务器上运行 `sudo cat /home/soulstream/soulstream/.admin-password`。选择仪表盘工具栏中的**打开 atom**，可在新标签页以**设置 → 运行时设置 → Atom**中的**公开URL**打开 atom。

在新的浏览器中，仪表盘默认打开常驻助手会话页面 (`/persistent`)。可在**设置 → 外观与阅读**中更改此行为。安装程序在**设置 → 运行时设置 → 编排器**中开启**持久会话引导**，因此连接第一个编程智能体时，仪表盘会用默认智能体组中的 PAS 智能体 Seo Soyoung (PAS) (`seosoyoung-pas`) 创建并打开一个默认的常驻会话。

<a id="updating"></a>
### 更新

重新运行同一条单行命令即可更新。如果省略 `--ref` 和 `--atom-ref`，两个仓库都会切换到已验证渠道的最新 `origin/beta` 提交。省略 `--backends` 会保留已保存的后端列表。如果已有安装缺少 atom，同一条命令也会安装 atom。

安装程序会在停止任何服务前检查两个仓库。遇到以下情况会中止，服务继续运行：有未提交的改动、目录不是 Git 仓库、无法解析版本、`origin` 中没有本地提交、Soulstream 版本早于对 atom 的支持、当前 `HEAD` 不是目标版本的祖先（包括从领先于 `beta` 的 `main` 安装的服务器），或者运行中的安装程序与目标版本的 `install/install.sh` 不同。对已有安装，两项祖先检查和安装程序比较会在更改软件包、Node.js 或 CLI 之前执行。从 `main` 安装的服务器应继续用 `main` 上的安装程序并传入 `--ref main --atom-ref main`，直到 `beta` 追上。这两类检查只在省略 `--ref` 和 `--atom-ref` 时执行。未跟踪的安装文件（配置文件和 `.env`）不会阻止更新。

更新会保留密钥、管理员密码（无需输入，先读取运行时设置中的**仪表盘管理员密码**，该值为空时再读取 `/home/soulstream/soulstream/.admin-password`）、两个数据库（`soulstream` 和 `atom`）、工作区、安装程序未管理的 `.env` 行，以及手动编辑过的配置文件。如果修改过受管理的配置文件，安装程序会把新的默认配置写到同一目录中的 `<file>.installer-new`，并在结束时列在 `Configuration:` 下，原文件仍可继续使用。参阅[受管理的配置文件](configuration.md#files-the-linux-installer-manages)。

检查通过后，安装程序会停止 `soulstream-worker`、`soulstream-orch` 和 `soulstream-atom`，然后切换源码、构建、迁移并重启服务。结束时会显示两个仓库更新前后的版本。如果服务停止后某一步失败，三个服务都会保持停止，`/home/soulstream/soulstream/.local/install-state.json` 会保存失败步骤和版本。修复原因后重新运行即可。检出的版本和数据库都需要手动回滚。安装程序在非纯新增的数据库架构变更前备份 `soulstream`，并在每次迁移前备份非空的 `atom` 数据库。转储文件写入 `/home/soulstream/soulstream/.local/backups/`，权限为 `0600`，每个数据库保留最新的 3 份。重试失败的更新时，沿用该次更新的第一份 `atom` 备份，不会生成新的转储。失败信息和 `install-state.json` (`backups`) 会列出备份路径和恢复命令。仅在放弃新版本时恢复备份。保持服务停止，检出兼容版本，然后在 `root` Shell 中恢复到空数据库。

<a id="changing-the-administrator-password"></a>
### 更改管理员密码

如果要更改 Soulstream 仪表盘与 atom 共用的管理员密码，并使 `/home/soulstream/soulstream/.admin-password` 保持同步，请在交互式 SSH 会话中用 `--set-admin-password` 重新运行同一条单行安装命令；非交互式更改请传入 `--admin-password-file <path>`。省略 `--backends` 即可保留已保存的后端列表。如果服务器采用 Tailscale 模式，也带上 `--tailscale`。

```bash
bash -c 'set -euo pipefail; tmp=$(mktemp); trap "rm -f \"$tmp\"" EXIT; curl -fsSL https://raw.githubusercontent.com/eiaserinnys/soulstream/beta/install/install.sh -o "$tmp"; bash "$tmp" --set-admin-password'
```

以下命令从 root 拥有、权限为 `0600` 的文件读取新密码，无需交互。

```bash
bash -c 'set -euo pipefail; tmp=$(mktemp); trap "rm -f \"$tmp\"" EXIT; curl -fsSL https://raw.githubusercontent.com/eiaserinnys/soulstream/beta/install/install.sh -o "$tmp"; bash "$tmp" --admin-password-file /root/.soulstream-pass'
```

如果省略 `--ref` 和 `--atom-ref`，这条命令也会把服务器更新到 `beta` 渠道最新的已验证版本。新密码立即用于仪表盘和 atom。安装程序会在停止服务前验证新密码。服务停止后，安装程序先写入 `/home/soulstream/soulstream/.admin-password`，再更新 `/home/soulstream/atom/.env`，重启 `soulstream-atom` 并验证能否访问 atom 的初始数据。在密码模式下，还会更新**仪表盘管理员密码**运行时设置，重启 `soulstream-orch` 并验证仪表盘登录。如果后续步骤失败，重新运行安装程序，它会从 `.admin-password` 读取新密码并更新其余文件。在**设置 → 运行时设置 → 认证边界**中更改**仪表盘管理员密码**并重启 `soulstream-orch`，只会更改仪表盘密码。下次运行安装程序时，该值也会应用到 `.admin-password` 和 atom。请勿手动编辑 atom 的密码文件。

<a id="tailscale-serve"></a>
### Tailscale Serve

要使用获准的 Tailscale 账号免密访问 Soulstream，请在安装命令中加入 `--tailscale`。在 tailnet 中启用 MagicDNS 和 HTTPS。如果出现登录网址，请在 10 分钟内批准。已经连接的设备会跳过此步骤。

```bash
bash -c 'set -euo pipefail; tmp=$(mktemp); trap "rm -f \"$tmp\"" EXIT; curl -fsSL https://raw.githubusercontent.com/eiaserinnys/soulstream/beta/install/install.sh -o "$tmp"; bash "$tmp" --tailscale --tailscale-user owner@example.com'
```

如果运行的是本地副本，例如 `bash install/install.sh`，请同时传入 `--ref` 和 `--atom-ref`。省略时，本地文件一旦与 `origin/beta` 上的 `install/install.sh` 不同，安装程序就会停止。

个人设备省略 `--tailscale-user` 时使用设备本身的账号。带标签的设备必须指定该选项。如果使用认证密钥，请将其保存在文件中，再通过 `--tailscale-auth-key-file <path>` 传入，避免密钥出现在进程参数里。安装后，在已登录获准账号的 tailnet 设备上打开显示的 HTTPS 网址。服务器的本地进程可以伪造身份请求头，因此请只在该主机上运行受信任的进程。

atom 使用同一主机的 `:8443` 端口，地址为 `https://<MagicDNS-name>:8443`。用安装时设置的管理员密码登录。密码保存在 `/home/soulstream/soulstream/.admin-password`，可以用 `sudo cat` 查看。

要切回密码模式，请去掉 `--tailscale` 再运行安装命令。要关闭 Serve 访问并断开设备连接，请运行 `tailscale serve reset && tailscale logout`。

<a id="uninstalling"></a>
### 卸载

在安装 Soulstream 的专用服务器上以 `root` 身份运行卸载程序。

```bash
bash -c 'set -euo pipefail; tmp=$(mktemp); trap "rm -f \"$tmp\"" EXIT; curl -fsSL https://raw.githubusercontent.com/eiaserinnys/soulstream/beta/install/uninstall.sh -o "$tmp"; bash "$tmp"'
```

非交互式运行时，请在内层命令中传入 `--yes`。

```bash
bash -c 'set -euo pipefail; tmp=$(mktemp); trap "rm -f \"$tmp\"" EXIT; curl -fsSL https://raw.githubusercontent.com/eiaserinnys/soulstream/beta/install/uninstall.sh -o "$tmp"; bash "$tmp" --yes'
```

卸载程序在更改任何内容前，会扫描服务器、列出检测到的项目，然后通过 `/dev/tty` 请求确认一次。如果没有交互式终端且没有传入 `--yes`，则直接退出。彻底卸载后再次运行，程序会显示 `Nothing to uninstall.`，并以 `0` 退出。

如需保留数据副本，请在卸载前导出两个数据库，并将工作区归档到 `/home/soulstream` 之外。

```bash
sudo -u postgres pg_dump -Fc soulstream > /root/soulstream.pgdump && sudo -u postgres pg_dump -Fc atom > /root/atom.pgdump && tar -czf /root/soulstream-workspace.tar.gz -C /home/soulstream workspace
```

Linux 安装程序面向专用服务器。确认卸载后，卸载程序会按名称删除以下 Soulstream 资源。

- `soulstream-worker.service`、`soulstream-orch.service` 和 `soulstream-atom.service`，以及剩余的 `soulstream` 进程和 `soulstream` 用户的 crontab。
- PostgreSQL 中的 `soulstream` 和 `atom` 数据库（会话历史、文件夹、卡片、页面和 atom 文档）。如果其他数据库中的对象不依赖 `soulstream` PostgreSQL 角色，也会删除该角色。
- `soulstream` 系统用户和整个 `/home/soulstream`，包括工作文件、Git 工作树、`/home/soulstream/soulstream/.local/backups` 中的自动数据库备份、管理员密码、按用户安装的 CLI，以及保存的 Claude、Codex 和 Antigravity 登录凭据。
- 安装日志 `/var/log/soulstream-install.log`。

如果安装了 Tailscale，卸载程序会用 `tailscale serve status --json` 检查状态。仅当 HTTPS 端口 `443` 和 `8443` 的 `/` 路由分别代理到 Soulstream (`http://127.0.0.1:5200`) 和 atom (`http://127.0.0.1:4200`) 时，才会关闭对应路由并再次检查 Serve 状态。这两个端口上的其他路径和其他所有端口保持原样。

对于 `/usr/local` 下的全局工具，只有 `/etc/soulstream/install-receipt.json` 记录为安装程序添加的 `@openai/codex`、Corepack 启动脚本 (`pnpm`、`pnpx`、`yarn`、`yarnpkg`) 和 Node.js 才会被移除。卸载 Node.js 和 Corepack 启动脚本还要求 `/usr/local/bin/node --version` 与记录的版本一致，且 `/usr/local/lib/node_modules` 下没有其他全局 npm 软件包。条件不满足时，卸载程序会保留这些工具，并在结束时列出保留的项目。所有步骤都成功后，也会删除 `/etc/soulstream/install-receipt.json`。

卸载程序会保留操作系统的 `apt` 软件包（例如 `postgresql-17`、`git` 和 `tmux`）、安装前就有或没有安装记录的工具，以及 Tailscale 软件包和设备登录。要从 tailnet 断开服务器，请运行 `tailscale logout`。

如果任一 Soulstream 服务停止失败，或无法确认服务已经停止，卸载程序会报告失败并跳过进程、数据库、`/usr/local` 工具、`soulstream` 用户和 `/home/soulstream` 的删除。如果剩余的 `soulstream` 进程未退出，则跳过删除该用户和 `/home/soulstream`。某一步失败时，不依赖它的步骤会继续执行。最后，卸载程序会列出失败项，保留 `/etc/soulstream/install-receipt.json`，并返回退出码 `1`。如果之前删除 `/usr/local` 中的工具失败，也会保留 `/usr/local/bin/node`。修复原因后重新运行命令，以完成清理。

<a id="security-and-permissions"></a>
## 安全与权限

Linux 安装程序会配置个人自动化环境，编程智能体可以直接编辑服务器上的文件并运行命令，无需逐次确认。请在安装前读完本节。

<a id="accounts-and-network-access"></a>
### 账号与网络访问

- 三个服务都以 `soulstream` 用户身份运行，无需 `root` 权限。
- 编排服务器（端口 `5200`）、工作进程 (`4205`) 和 atom (`4200`) 只监听 `127.0.0.1`。安装程序不配置防火墙，服务器上的其他服务使用你自己的网络规则。
- 在默认密码模式下，仪表盘和 atom 都要求输入共用的管理员密码。工作进程的 MCP 端点需要 `Authorization: Bearer` 令牌；安装程序在**设置 → 运行时设置 → 节点默认值**中开启**要求MCP认证**。
- 安装程序通过 `useradd -m -d /home/soulstream -s /bin/bash soulstream` 创建 `soulstream` 用户，未传入组相关选项。它不会把该用户加入 `sudo` 组，也不会写入 sudoers 条目。
- 如果 `/root/.ssh/authorized_keys` 存在，而 `soulstream` 用户还没有 `authorized_keys`，安装程序会把文件复制到 `/home/soulstream/.ssh/authorized_keys`。任何能够登录 `root` 的密钥都能登录 `soulstream`。

<a id="what-agents-can-do"></a>
### 智能体可以执行的操作

安装后的工作进程中，**设置 → 运行时设置**里本地节点的**会话隔离模式**为 `off`，因此会话在没有隔离的情况下运行。本指南不介绍如何开启隔离。各后端使用以下设置，无需审批即可执行。

- **Claude** 的默认权限模式为 `bypassPermissions`，并启用 SDK 选项 `allowDangerouslySkipPermissions`。可以在智能体配置中用 `claude_permission_mode` 更改，安装程序不设置该值。
- **Codex** 使用应用服务器适配器运行。线程以 `approvalPolicy: "never"` 和 `sandbox: "danger-full-access"` 启动，每轮使用 `sandboxPolicy: { type: "dangerFullAccess" }`。
- **Antigravity** 的 `agy` 以 `--dangerously-skip-permissions` 启动。

智能体可以 `soulstream` 用户身份，在该账号有权限的范围内编辑文件和运行命令。安装程序为服务创建的文件归 `soulstream` 用户所有，因此智能体可以读取。`0600` 权限会限制其他用户访问。

- `/home/soulstream/soulstream/.env.orch` 和 `.env.soul-server-ts`（权限 `0600`）包含数据库密码和服务 Bearer 令牌，以及安装程序所建工作进程的本地 MCP 授权值。JWT 密钥、管理员密码等其他密钥保存在 PostgreSQL 的中央运行时设置中。
- `/home/soulstream/atom/.env`（权限 `0600`）包含 atom 数据库 URL、JWT 密钥和管理员密码。
- `/home/soulstream/soulstream/.admin-password` 和 `.atom-api-key`（权限 `0600`）。
- `/home/soulstream/soulstream/.local/backups/` 中的更新备份包含会话历史、卡片和 atom 文档。目录权限为 `0700`，转储文件权限为 `0600`。
- 保存在 `/home/soulstream` 下的 Claude、Codex 和 Antigravity 登录凭据。

请安装在未存放其他数据的专用服务器或虚拟机上，只在该环境中放置可以交给智能体的凭据。

<a id="requirements"></a>
## 运行要求

- **Node.js** 24 或更高版本 (`>=24`)。
- **pnpm** `10.32.1`（通过 `corepack enable` 管理）。
- **PostgreSQL** 用于 `orch-server-ts` 的权威数据存储。执行工作进程 (`soul-server-ts`) 不连接 PostgreSQL。
- **Python** 3.11 或更高版本（Windows 工作进程安装程序会检查）。

<a id="windows-full-installer"></a>
## Windows 完整安装程序

PowerShell 安装程序 ([`install/install-windows.ps1`](../../install/install-windows.ps1)) 会在一台 Windows 计算机上直接安装编排服务器、本地工作进程、atom 和仪表盘，无需 Docker 或 WSL。需要 x64 版 Windows 10 或 11，并以管理员身份启动 PowerShell。Windows PowerShell 5.1 和 PowerShell 7 都能运行，执行策略不限。请预留约 4 GB 内存和 10 GB 磁盘空间。

```powershell
irm https://raw.githubusercontent.com/eiaserinnys/soulstream/beta/install/install-windows.ps1 | iex
```

要传入选项，请将脚本作为脚本块运行。

```powershell
& ([scriptblock]::Create((irm 'https://raw.githubusercontent.com/eiaserinnys/soulstream/beta/install/install-windows.ps1'))) -WorkerPort 4305
```

省略 `-Ref` 和 `-AtomRef` 时，Soulstream 和 atom 都从经过验证的 `origin/beta` 分支安装。要使用最新的开发提交，请同时传入 `-Ref main -AtomRef main`。

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `-InstallRoot` | `%LOCALAPPDATA%\SoulstreamServer` | 安装目录。如果目录非空且不是此安装程序创建的，安装会中止 |
| `-WorkerPort` | `4205` | 工作进程端口。内部 MCP 端口是紧接着的下一个端口 |
| `-Backends` | `claude,codex` | 要配置的编程智能体。Windows 不支持 Antigravity |
| `-PublicUrl`、`-AtomPublicUrl` | `http://127.0.0.1:5200`、`http://127.0.0.1:4200` | 浏览器打开仪表盘和 atom 的地址，适用于反向代理等地址与默认值不同的情况。每个值都是没有路径的 `http://` 或 `https://` 源。服务器仍在 `5200` 和 `4200` 上监听 |
| `-Ref`、`-AtomRef` | `beta` | Soulstream 和 atom 的分支、标签或提交 |
| `-PostgresPassword` | 无 | PostgreSQL 17 的超级用户密码。已有服务时，安装程序用它登录。由安装程序自己安装 PostgreSQL 时，会把它设为该密码（只能是单行的可打印 ASCII 字符，否则在开始安装前就会停止）。省略时随机生成密码 |
| `-AdminPasswordFile` | 无 | 存放管理员密码的单行文件。省略时生成新密码 |
| `-Lang` | 保存或检测到的语言 | 完整安装使用的[安装语言](#installer-language) |
| `-NonInteractive` | 关闭 | 跳过所有输入提示 |

安装程序会配置以下内容。

- 通过 `winget` 安装缺少的工具：Node.js 24 及以上但低于 26（缺少时安装 Node.js 24）、Git、Python 3.11 或更高版本，以及 pnpm `10.32.1`。
- PostgreSQL 17。如果已有 `postgresql-x64-17` 服务，就使用该服务并将其设为自动启动。否则安装只在 `localhost` 上监听的服务，并将超级用户密码存到 `<InstallRoot>\.postgres-superuser-password`。密码通过临时文件而不是 `winget` 命令行传给 PostgreSQL 安装程序，`<InstallRoot>\logs` 中的安装程序日志副本会将其遮蔽。在已有安装上不带 `-PostgresPassword` 重新安装时，会依次从该文件和 `%USERPROFILE%\.soulstream-postgres-superuser-password`（见下文卸载）读取密码。
- `soulstream` 和 `atom` 数据库，以及 `soulstream` 角色。
- 从源码构建的 Soulstream 和 atom，分别位于 `<InstallRoot>\soulstream` 和 `<InstallRoot>\atom`。智能体工作区为 `<InstallRoot>\workspace`。
- 所选且尚未安装的 Claude Code CLI（官方 Windows 安装程序）和 Codex CLI (`npm install -g @openai/codex`)。已有的 CLI 和用户文件夹中的设置会保留。Claude 安装程序把 `claude.exe` 放在 `%USERPROFILE%\.local\bin`，不添加到 `PATH`。工作进程在该路径查找 CLI，用户的 `PATH` 保持原样。若仍找不到所选 CLI，安装会停止，并提示如何安装该 CLI 或将其从 `-Backends` 中移除。
- `<InstallRoot>\venv` 中的 [Haniel](https://github.com/eiaserinnys/haniel)，它会运行 atom (`4200`)、编排服务器 (`5200`) 和工作进程三个服务。所有服务只监听 `127.0.0.1`。如果端口已被占用，安装程序会显示占用端口的程序并中止。

安装完成后，打开 `http://127.0.0.1:5200`，用管理员密码登录。安装程序不会显示密码，只告知保存密码的文件路径 `<InstallRoot>\soulstream\.admin-password`。atom 在 `http://127.0.0.1:4200`，使用同一密码登录。如果 atom 仪表盘构建失败，atom API 仍可使用，Soulstream 仪表盘会隐藏 atom 链接，安装程序会在 Notes 中说明这一情况。

Soulstream 把自己的 Claude 和 Codex 登录凭据保存在 `<InstallRoot>\agent-home`。你原有的 Claude Code 和 Codex CLI 登录仍可继续使用。安装后，请在仪表盘中登录一次。要连接编程智能体，打开**设置 → AI 连接与用量**。连接 Claude 时，展开对应行并选择**添加账号**。连接 Codex 时，打开仪表盘显示的网址并输入一次性代码。

你登录 Windows 时，Soulstream 通过名为 `SoulstreamServer` 的计划任务启动。任务不保存 Windows 密码，因此只在你登录期间运行。安装程序会立即启动任务。如果在当前会话中任务未启动，安装程序会说明这一情况并直接启动 Soulstream。下一次登录时由计划任务接管。

重新运行同一命令会重新构建服务。安装程序会保留密钥、管理员密码和数据库，重写配置后重启服务。除非传入 `-PublicUrl` 或 `-AtomPublicUrl`，否则运行时设置中保存的公开地址（**设置 → 运行时设置 → 认证边界**中的**Soulstream公开URL**和**CORS允许来源**，以及**设置 → 运行时设置 → Atom**中的**公开URL**）和 atom 的 `FRONTEND_URL` 都会保留，包括你在仪表盘中修改过的值。`config\` 下手动改过的文件会保留，新版本会以 `.installer-new` 为后缀写在同一目录。如果现有数据库版本落后于要安装的版本，安装程序会中止并说明情况，现有数据库版本保持原样。

Windows 默认关闭会话隔离，会话直接在工作进程内运行。Antigravity 和 Tailscale 不受支持。

要卸载，请在以管理员身份启动的 PowerShell 中运行以下命令。如果安装到其他目录，请加上 `-InstallRoot <folder>`。如果 PostgreSQL 由你自行安装，请加上 `-PostgresPassword <password>`，省略时程序会提示输入。

```powershell
& ([scriptblock]::Create((irm 'https://raw.githubusercontent.com/eiaserinnys/soulstream/beta/install/uninstall-windows.ps1')))
```

卸载程序会停止并删除计划任务及其进程，删除 `soulstream` 和 `atom` 数据库、`soulstream` 角色以及安装目录。PostgreSQL 和编程智能体 CLI 会保留。删除安装目录前，卸载程序会把 PostgreSQL 超级用户密码文件移到 `%USERPROFILE%\.soulstream-postgres-superuser-password`（仅当前用户可读），并且只显示这个路径而不是密码；下次安装会从这里读取。卸载程序只处理带有 `.soulstream-windows-install` 标记文件的目录，因此 `%LOCALAPPDATA%\Soulstream` 中的 Soulstream 桌面应用不会被移除。

日志位于 `<InstallRoot>\logs`，包含 `haniel.log`、`haniel.out.log`、`haniel.err.log`，以及每个服务的日志 (`atom.log`、`orch.log`、`worker.log`)。如果某一步失败，安装程序会显示相关日志的末尾内容。

<a id="windows-worker-installer"></a>
## Windows 工作进程安装程序

PowerShell 安装程序 ([`install/install.ps1`](../../install/install.ps1)) 将 Windows 上的 `soul-server-ts` 工作进程注册到已有的远程 `orch-server-ts` 控制平面。此脚本只注册工作进程。编排服务器的安装和数据库迁移由远程端负责。

脚本在安装前检查 Python 是否为 3.11 或更高版本，以及 Node.js 是否为 24 或更高版本。如果缺少 Claude Code CLI、[Haniel](https://github.com/eiaserinnys/haniel) 或 pnpm `10.32.1`，脚本会安装它们。随后生成 `haniel.yaml` 和 `.env.soul-server-ts`、构建 `soul-server-ts` 并启动工作进程服务。

交互式安装使用以下命令。

```powershell
irm https://raw.githubusercontent.com/eiaserinnys/soulstream/main/install/install.ps1 | iex
```

非交互式安装使用以下命令。

```powershell
& ([scriptblock]::Create((irm 'https://raw.githubusercontent.com/eiaserinnys/soulstream/main/install/install.ps1'))) `
  -NonInteractive `
  -UpstreamUrl $env:SOULSTREAM_UPSTREAM_URL `
  -AuthBearerToken $env:SOULSTREAM_AUTH_BEARER_TOKEN
```

安装程序的默认值和选项如下。

- 默认安装目录 (`-InstallDir`) 为 `%USERPROFILE%\soulstream`。
- 默认智能体工作区 (`-WorkspaceDir`) 为 `%USERPROFILE%\workspace`。
- 默认工作进程端口 (`-Port`) 为 `3105`。
- `-NonInteractive` 模式必须指定 `-UpstreamUrl`（远程编排服务器的 WebSocket URL）和 `-AuthBearerToken`（共用服务令牌）。
- Haniel 默认关闭自动应用。检测到新提交时会请求批准，批准后才拉取提交并重启服务。

<a id="running-from-source"></a>
## 从源码运行

在仓库根目录运行所有工作区命令。

1. 启用 Corepack 并安装依赖。

```bash
corepack enable
pnpm install --frozen-lockfile
```

2. 启动服务后，在仪表盘设置中配置智能体。

3. 在仓库根目录为工作进程创建 `.env.soul-server-ts`。请在构建前准备好该文件。构建过程会在发布清单中记录文件的指纹。如果文件不再匹配，工作进程会报告 `release manifest mismatch: deployment_env_identity` 并中止启动。

```dotenv
SOULSTREAM_NODE_ID=local-worker
SOULSTREAM_UPSTREAM_URL=ws://127.0.0.1:5200/ws/node
EVENT_OUTBOX_DIR=.local/event-outbox
HOST=127.0.0.1
PORT=4205
MCP_INTERNAL_PORT=4206
ENVIRONMENT=development
```

4. 构建当前使用的 TypeScript 软件包。

```bash
pnpm --dir unified-dashboard build
pnpm --dir orch-server-ts build
pnpm --dir soul-server-ts build
```

如果之后修改了 `.env.soul-server-ts` 或拉取了新提交，请在启动工作进程前再次运行 `pnpm --dir soul-server-ts build`。

<a id="fresh-database-initialization"></a>
## 初始化新的数据库

启动 `orch-server-ts` 前，请先初始化一个全新的空 PostgreSQL 数据库。`fresh-install` 命令也会验证已经是最新版本的数据库。如果已有数据库仍有迁移需要通过 Haniel 发布流程应用，该命令会中止。

```bash
export DATABASE_URL=postgresql://user:password@127.0.0.1:5432/soulstream
SOULSTREAM_RELEASE_ID=local-1 node packages/db-schema/scripts/migrate.mjs fresh-install
```

`SOULSTREAM_RELEASE_ID` 是此次安装的发布名称，必填，可以是任意非空值。命令会输出一行 JSON 结果，可能在仓库根目录留下未跟踪的 `.haniel/` 文件夹，用于保存数据库备份记录。Git 会忽略该文件夹。

启动编排服务器前，先在运行时设置中设定公开 URL 和仪表盘目录。上面的 `fresh-install` 命令已在当前 shell 中设置 `DATABASE_URL`。

```bash
DATABASE_URL="$DATABASE_URL" corepack pnpm --dir orch-server-ts runtime-config:recover \
  --set authBoundary.soulstreamPublicUrl=http://127.0.0.1:5200 \
  --set orchestrator.dashboardDir="$PWD/unified-dashboard/dist"
```

启动编排服务器。

```bash
ENVIRONMENT=development \
HOST=127.0.0.1 \
PORT=5200 \
DATABASE_URL="$DATABASE_URL" \
pnpm --dir orch-server-ts start
```

**设置 → 运行时设置**中的 **Claude OAuth** 包含可选的 OAuth**客户端ID**和**回调URL**。将两者留空时，只会关闭从浏览器连接 Claude 账号的流程，编排服务器和其他功能照常运行。如果你有 OAuth 应用，请在那里设置这两个值，并在应用中登记回调 URL，例如 `http://127.0.0.1:5200/api/nodes/claude-auth/callback`。

如果**设置 → 运行时设置 → 编排器**中的**仪表盘目录**为空，编排服务器不会提供仪表盘，`GET /` 会返回 `404`。先构建仪表盘（第 4 步），再将**仪表盘目录**设为 `unified-dashboard/dist`。

在另一个终端中，从仓库根目录启动工作进程，使它能加载 `.env.soul-server-ts`。

```bash
node soul-server-ts/dist/main.js
```

要让智能体使用工作进程的 MCP 服务器，请在**设置 → 运行时设置 → 节点默认值**中开启**启用MCP**并保存，然后重启工作进程。**MCP路径**默认为 `/mcp`。其他工作进程设置也在**设置 → 运行时设置**中，重启工作进程后生效。

开发工作进程时，如果无需打包，也可以运行以下命令。

```bash
pnpm --dir soul-server-ts dev
```

默认的本地端点如下。

- Web 仪表盘：`http://127.0.0.1:5200/`。
- 编排服务器健康检查：`http://127.0.0.1:5200/api/health`。编排服务器没有返回 JSON 的 `/health` 路由。设置**仪表盘目录**后，`/health` 返回仪表盘页面。
- 工作进程健康检查：`http://127.0.0.1:4205/health`。`source_commit` 是构建时检出的 `HEAD`。执行 `git pull` 后会继续显示旧提交，直到重新构建。
- 节点内部 MCP 端点：`http://127.0.0.1:4206/mcp/internal`。它绑定到 `127.0.0.1`，工作进程的公开监听端口没有 MCP 路由。

<a id="dashboard-dev-server"></a>
## 仪表盘开发服务器

要运行 `unified-dashboard` 的 Vite 开发服务器并启用热模块替换，请通过 `VITE_API_BASE` 指向正在运行的编排服务器。未设置此变量时，开发服务器会中止启动。

```bash
VITE_API_BASE=http://localhost:5200 pnpm --dir unified-dashboard dev
```

`vite preview` 用于静态预览已构建的 `dist/`，无需 `VITE_API_BASE` 即可启动。只有需要把 `/api` 和 `/cogito` 转发给编排服务器时，才设置该变量。

<a id="mobile-app-dev-start"></a>
## 启动移动应用开发服务器

`soul-app` 是 pnpm 工作区之外的独立 Expo 软件包。用 `npm --prefix soul-app` 安装依赖并启动 Expo 开发服务器。

```bash
npm --prefix soul-app ci
npm --prefix soul-app start
```

各平台的 Expo 脚本位于 [`soul-app/package.json`](../../soul-app/package.json)。

```bash
npm --prefix soul-app run ios
npm --prefix soul-app run android
npm --prefix soul-app run web
```

<a id="if-an-install-or-update-fails"></a>
## 安装或更新失败时

查看报错，再使用 `journalctl -u soulstream-orch`、`journalctl -u soulstream-worker` 或 `journalctl -u soulstream-atom` 检查出错服务的日志。安装程序日志位于 `/var/log/soulstream-install.log`。修复原因后，重新运行同一条命令。
