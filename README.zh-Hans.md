# Soulstream

[English](README.md) | [한국어](README.ko.md) | [日本語](README.ja.md) | **简体中文**

**Soulstream 是一个供你和编程智能体协作的个人工作区。** 你可以把工作交给 Claude Code、Codex 等智能体，在同一处查看多项任务的进度和结果，并在下一次对话中接着做。

> **公开测试版。** 请在具有 root 权限的全新 Debian 13 (`x86_64`) 服务器上运行 Soulstream。先阅读[安装前须知](#before-you-install)。

仪表盘、atom，以及全新安装附带的初始指令和技能支持韩语、英语、日语和简体中文。在**设置 → 外观与阅读 → 语言**中可以切换仪表盘语言。[安装程序默认使用系统语言](docs/guide/installation.zh-Hans.md#installer-language)，遇到繁体中文环境时使用英语。

![Soulstream 仪表盘](docs/screenshots/dashboard.png)

截图为韩语界面，显示的是演示数据。

<a id="how-it-works"></a>
## 工作流程

```mermaid
flowchart LR
  Ask["You ask for work in a conversation"] --> Card["A card holds the request and check items"]
  Card --> Session["An agent session (Claude Code, Codex, and others) does the work"]
  Session --> Results["Progress, results, and evidence collect on the card"]
  Results --> Review["You review: complete the card or ask for fixes"]
  Review --> Next["The next conversation continues from the same context"]
```

- **委派工作。** 在对话中提出请求后，系统会创建一张带确认项的卡片，由智能体会话执行任务。
- **查看进度。** 助手对话旁的汇报看板列出正在处理和最近完成的卡片。会话输出实时显示。
- **审核结果。** 每个确认项都附有结果和依据。你可以将卡片标记完成，也可以留言或发送后续消息要求修改。
- **继续工作。** 卡片、会话历史和 atom 中的指令会保留下来，下次对话可以接着当前的工作做。

![审核中的卡片详情，显示确认项、记录的结果和关联的审核会话](docs/screenshots/card-detail.png)

<a id="install"></a>
## 安装

<a id="before-you-install"></a>
### 安装前须知

- **适用人群。** 你需要会准备 Linux 服务器、通过 SSH 连接、用 `journalctl` 查看服务日志，并能在更新失败时自行恢复。
- **智能体权限。** 按安装后的默认设置，Claude、Codex 和 Antigravity 以 `soulstream` 用户身份运行，无需审批。它们可以编辑该账号能访问的文件，也可以运行命令。会话隔离默认关闭。请安装在未存放其他数据的专用服务器或虚拟机上。
- **更新失败。** 如果更新在服务停止后失败，服务会保持停止，直到你修复原因并重新运行同一命令。数据库需要手动恢复。详情见[安全与权限](docs/guide/installation.zh-Hans.md#security-and-permissions)。

在全新的 Debian 13 (`x86_64`) 服务器上，以 `root` 身份运行以下单行安装命令。建议至少配备 2 vCPU、4 GB 内存和 40 GB 磁盘空间。

```bash
bash -c 'set -euo pipefail; (command -v curl >/dev/null 2>&1 && test -f /etc/ssl/certs/ca-certificates.crt) || (apt-get update && apt-get install -y curl ca-certificates); tmp=$(mktemp); trap "rm -f \"$tmp\"" EXIT; curl -fsSL https://raw.githubusercontent.com/eiaserinnys/soulstream/beta/install/install.sh -o "$tmp"; bash "$tmp" --backends claude,codex'
```

默认安装经过验证的 Soulstream 和 atom 的 `beta` 渠道版本。要使用最新的开发提交，请将 `install.sh` 的下载来源从 `beta` 改为 `main`，并传入 `--ref main --atom-ref main`。

`--backends` 接受用逗号分隔的 `claude`、`codex`、`antigravity` 列表，默认值为 `claude,codex`。第一项是默认配置使用的后端。有关 `--ref`、`--atom-ref`、`--tailscale` 等选项，请参阅[安装指南](docs/guide/installation.zh-Hans.md)。

在交互式终端中，安装程序会要求设置 Soulstream 和 atom 共用的管理员密码。按 Enter 可生成密码，并在安装结束时显示一次。非交互式安装请传入 `--admin-password-file <path>`。安装后可按[更改管理员密码](docs/guide/installation.zh-Hans.md#changing-the-administrator-password)中的步骤修改。

安装程序会配置仪表盘、编排服务器、执行工作进程、atom（存放指令和技能的知识树）、PostgreSQL 和三个 systemd 服务。完整清单见 [Linux 单行安装程序](docs/guide/installation.zh-Hans.md#linux-one-line-installer)。

<a id="after-installing"></a>
### 安装后

按顺序完成以下三步。

#### 打开仪表盘和 atom

在默认密码模式下，两个服务只监听 `127.0.0.1`。通过 SSH 转发两个端口后，就能在本机浏览器中打开它们。

```bash
ssh -L 127.0.0.1:5200:127.0.0.1:5200 -L 127.0.0.1:4200:127.0.0.1:4200 user@example.com
```

在 `http://127.0.0.1:5200` 打开 Soulstream，在 `http://127.0.0.1:4200` 打开 atom。两处都使用安装时设置的管理员密码。如果你按 Enter 生成了密码，请使用终端中显示过一次的密码。安装时未使用终端，或之后需要查看保存的密码时，请在服务器上运行以下命令。

```bash
sudo cat /home/soulstream/soulstream/.admin-password
```

之后要改管理员密码时，请在交互式 SSH 会话中以 `root` 身份运行以下命令。终端会要求输入新密码。

```bash
bash -c 'set -euo pipefail; tmp=$(mktemp); trap "rm -f \"$tmp\"" EXIT; curl -fsSL https://raw.githubusercontent.com/eiaserinnys/soulstream/beta/install/install.sh -o "$tmp"; bash "$tmp" --backends claude,codex --set-admin-password'
```

这条命令也会把服务器更新到 `beta` 渠道最新的已验证版本，并立即将新密码用于仪表盘和 atom。没有终端时，用 `--admin-password-file <path>` 代替 `--set-admin-password`。详情见[更改管理员密码](docs/guide/installation.zh-Hans.md#changing-the-administrator-password)。

#### 连接编程智能体

以管理员身份登录后，打开**设置 → 连接编程智能体**，在浏览器中连接 Claude、Codex 和 Antigravity。

- **Claude** 使用安装程序启用的账号池。展开 Claude 所在的行，选择**添加账号**。
- **Codex** 使用设备代码认证。打开仪表盘显示的网址，输入一次性代码。如果仪表盘提示设备代码认证已关闭，请在 ChatGPT 设置的安全部分开启后重试。
- **Antigravity** 使用 Google 认证。打开仪表盘显示的网址，再把收到的代码粘贴回仪表盘。

如果用不了仪表盘，请参阅[安装指南](docs/guide/installation.zh-Hans.md)中通过 SSH 登录 Codex 和 Antigravity 的步骤。

#### 开始第一项工作

仪表盘默认打开常驻助手会话页面。连接第一个编程智能体后，Soulstream 会创建并打开默认的常驻助手会话。你可以在那里提出第一个请求。

粘贴以下请求即可试用完整流程。如果安装时选了英语以外的语言，请将示例中的文件夹和指南名称换成安装后的名称。简体中文安装对应的是**工作区**和 **Soulstream 使用指南**。

```text
Create a card in the Workspace folder and start it right away. Use the Soulstream guide in atom to write a one-page introduction to Soulstream. Explain what it is, describe three core features, and show how to get started. Track those three parts as check items, link each one to the document, and send it to me for review.
```

助手在**工作区**文件夹中创建卡片后，智能体会话开始工作。几分钟后，待审核的卡片会出现在对话旁。点击确认项中的链接可在仪表盘打开文档。选择**标记完成**即可关闭卡片。

![助手将第一个请求建成一张等待审核的卡片](docs/screenshots/first-run-review.png)

![通过确认项链接打开的第一项任务文档](docs/screenshots/first-run-document.png)

这两张截图来自全新安装的环境。

<a id="update-and-uninstall"></a>
### 更新与卸载

重新运行同一条安装命令即可[更新](docs/guide/installation.zh-Hans.md#updating)。如果发现本地有改动，安装程序会在停止服务前退出。要从专用服务器移除 Soulstream 和 atom，请参阅[卸载](docs/guide/installation.zh-Hans.md#uninstalling)。

<a id="other-options"></a>
### 其他安装方式

要在 Windows 上无需 Docker 运行整套服务，请在以管理员身份启动的 PowerShell 中运行 `irm https://raw.githubusercontent.com/eiaserinnys/soulstream/main/install/install-windows.ps1 | iex`。详情见 [Windows 完整安装程序](docs/guide/installation.zh-Hans.md#windows-full-installer)。要在 Windows 上添加工作进程，请参阅 [Windows 工作进程安装程序](docs/guide/installation.zh-Hans.md#windows-worker-installer)。要用 Node.js 22.5 或更高版本、pnpm 10.32.1 和 PostgreSQL 从源码运行，请参阅[从源码运行](docs/guide/installation.zh-Hans.md#running-from-source)。

<a id="documentation"></a>
## 文档

- [基本概念](docs/guide/concepts.md)介绍文件夹、卡片、会话、常驻助手会话、智能体、模型预设和节点。先阅读[功能概览](docs/guide/concepts.md#feature-overview)。
- [架构](docs/guide/architecture.md)包括系统图、控制平面与工作进程的职责、多节点路由、后端和仓库结构。
- [安装指南](docs/guide/installation.zh-Hans.md)说明 Linux 单行安装、更新、Tailscale Serve、卸载、Windows 完整安装与工作进程安装、源码构建、数据库初始化和本地开发服务器。
- [配置](docs/guide/configuration.md)介绍编排服务器和工作进程的环境变量、`agents.yaml`、安装程序管理的文件、atom 设置、模型目录数据文件和密钥处理。
- [智能体与工具](docs/guide/agents-and-tools.md)介绍技能目录 (`load_skill`)、MCP 工具组、工作树、页面、定期任务、自定义视图、附件和用量统计。
- [开发](docs/guide/development.md)包含软件包类型检查和测试脚本、Playwright 测试套件、截图重新生成方法和内部架构资料。
- [部署](docs/guide/deployment.md)介绍 Haniel 发布清单、数据库迁移的中央管理和工作进程的发布。
