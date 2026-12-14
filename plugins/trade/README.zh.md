# 安装外贸工作台插件

[English](README.md) | 中文

默认运行 `pnpm start` 启动企业 Web，打开 `http://127.0.0.1:23080/`。使用公司账号登录后，工作台通过 API 访问云端数据，从左侧栏进入「管理后台」。

## 运行环境

以下命令在 macOS 上验证过。准备 Git、Python 3.9 或更新版本、MySQL 服务端和命令行客户端（已测试 MySQL 9.6），以及符合项目要求的 Node.js 和 pnpm。Node.js 使用 24 系列的 24.22.3 或更新版本，或 26.13.1 及以上；pnpm 使用 11.28.5。确保终端可以执行 `node`、`npm`、`pnpm`、`mysqld` 和 `mysql`。

## 企业 Web 安装

```sh
git clone https://github.com/1028huli/deepseek-harness.git
cd deepseek-harness
pnpm start
```

打开[公司登录页](http://127.0.0.1:23080/)，用后台开通的账号和密码登录。平台管理员在「管理后台 → 公司管理」开通公司并指定公司管理员。公司管理员可以在本公司的「员工管理」添加员工。客户端通过[仓库配置](setup/company-web.json)中的 HTTPS 接口验证账号并按权限读取业务数据，无需填写云数据库凭据。

首次运行会安装依赖、构建插件、初始化本机 MySQL 并自动创建 `~/.dsh-trade-client`。这个目录保存本机凭据、公司会话和本机数据，请勿把它放进仓库或复制给其他用户。后续启动仍用 `pnpm start`，已有当前版本构建产物时可以用 `pnpm start --skip-build`。

首次登录会将数据目录绑定到该公司账号，另一个账号使用独立数据目录。发信在本机执行，邮件正文、附件、草稿和 AI 对话历史保存在本机。公司接口同步邮箱绑定、邮件头、已读状态、发信记录、营销进度和回调事件，并提供[邮件统计](dsh-mail-center/README.zh.md)。邮箱授权码保存在各自的 Mac 上，需要查看正文时，在这台 Mac 配置邮箱并同步收件。打开 `/trade-admin/sync` 查看同步状态。

## 本机独立安装

```sh
git clone https://github.com/1028huli/deepseek-harness.git
cd deepseek-harness
pnpm install --frozen-lockfile
pnpm run build:artifacts
python3 plugins/trade/setup/install.py
pnpm dsh web
```

打开启动时给出的本机登录链接。第一次打开会看到预览版说明。点击「继续」后，如果只想先看插件，可以点「添加 API Key」再选「稍后配置」。安装器会编译插件、初始化本机 MySQL、创建数据库账号、配对获客执行器，并把插件注册到 Web 配置。需要企业和员工账号登录、使用共享知识库时，在安装命令后加上 `--company-admin`。日常启动只需在同一仓库目录执行 `pnpm dsh web`。插件按目录注册，安装后请保留这个目录。

## 构建 Apple Silicon 企业测试包

准备 [Desktop 打包工具](../../apps/desktop/packaging/README.zh.md)和 Python。解压 MySQL Community Server 8.4 macOS ARM TAR 压缩包，暂存资源时使用解压目录。

```sh
pnpm install --frozen-lockfile
export DSH_TRADE_DESKTOP_PAYLOAD="$(mktemp -d)/company-trade"
node plugins/trade/setup/prepare-desktop.mjs "$DSH_TRADE_DESKTOP_PAYLOAD" /path/to/mysql-8.4-macos-arm64 https://47.112.218.113
pnpm run package:desktop:mac:arm64:unsigned
```

打开测试 DMG，将 DeepSeek Harness Trade 拖入「应用程序」。使用管理员开通的公司账号登录。客户端自动启动仅监听回环地址的 MySQL，完全退出应用时停止它。

## 构建 Windows 企业测试包

在 Windows x64 开发者 PowerShell 中使用较短的源码路径，准备 [Desktop 打包工具](../../apps/desktop/packaging/README.zh.md)、Python，并将 Git for Windows 的 `patch.exe` 加入 PATH。解压 MySQL Community Server 8.4 Windows x64 noinstall ZIP。使用 C++ 构建工具中的 x64 `Microsoft.VC143.CRT` 可再发行目录。

在 `apps/desktop/.env.windows` 配置企业测试包的独立 `DSH_DESKTOP_APP_ID` 和 Desktop 打包所需的测试更新策略地址。在源码目录之外选择一个尚未创建的绝对暂存路径。

```powershell
pnpm install --frozen-lockfile
$env:DSH_TRADE_DESKTOP_PAYLOAD = 'C:\dsh-trade-payload'
node plugins/trade/setup/prepare-desktop.mjs $env:DSH_TRADE_DESKTOP_PAYLOAD 'C:\mysql-8.4-winx64' 'https://47.112.218.113' 'C:\path\to\Microsoft.VC143.CRT'
pnpm run package:desktop:win:x64:unsigned
```

打包器在 [Windows 未签名输出目录](../../apps/desktop/packaging/README.zh.md)生成内部测试 EXE。安装后打开企业登录页，客户端自动创建本机 MySQL 账号。MySQL 监听回环地址，从系统托盘完全退出客户端时停止。应用的 `workspace` 数据目录保存本机配置、数据库和日志，备份时请一起保留。

## 第一次打开侧边栏

| 入口 | 可以做什么 |
| --- | --- |
| 业务看板 | 点击指标查看客户明细。按北京时间统计，今日发信客户按客户去重，近七天发信趋势按成功发送的邮件去重。已发送文件夹的副本不另计。可打开悬浮助手查询工作台数据。 |
| 公司管理 | 搜索自动化获客采集的公司，打开公司档案查看联系人和销售备注。 |
| 邮件中心 | 在邮箱设置里绑定自己的收发件邮箱，再使用收件箱、草稿和发信任务。首次安装的邮件列表为空。 |
| 自动化获客 | 使用「搜客」或「自动流获客」。执行实时搜索前，请在本机安装并登录支持的 Codex CLI，准备 Chrome 和网络连接。运行自动流时保持页面打开。 |
| 客户管理 | 在采集总表里选择客户放入公海池，或领取到「我的客户」。成功发信后进入「沟通中」，可以继续记录成交、不合适和熟客状态，为熟客评 S/A/B/C 级。 |
| 经营看板 | 查看季度目标、月结、采购供应、合同初审和经营周报。 |

## 数据目录与端口

企业 Web 默认使用 `~/.dsh-trade-client`，本机独立安装默认使用 `~/.dsh`。`acquisition/service/mysql` 保存专用 MySQL 实例的数据，包括 `acquisition` 和 `mail_center` 两个数据库。`trade-install` 以及两个插件各自的 `service` 目录保存安装时生成的本机凭据。备份时请同时保管数据库和配置密钥。

安装器使用五个回环端口，依次是 MySQL（33318）、获客服务（5290）、邮件服务（5291）、浏览器服务（8942）和浏览器调试（8943）。如需为本机独立安装指定其他端口，可在独立的数据目录中执行以下命令。

```sh
export DSH_HOME="$HOME/.dsh-trade-demo"
python3 plugins/trade/setup/install.py --ports 34918 25990 25991 28942 28943
pnpm dsh web --host 127.0.0.1 --port 3080
```

对同一套安装重复执行安装命令会保留原有凭据和数据。若首次安装检测到旧版插件数据，安装器会停下来；可用上面的独立目录方式试用。

## 源码与许可

宿主和侧边栏入口位于 [邮件中心](dsh-mail-center/) 和 [自动化获客](dsh-acquisition/)。两个插件直接挂载在 Harness 中。业务前后端和执行器来自 [GoodJob](https://github.com/huangguojia/GoodJob/tree/23b744551c52625e1dbc9e71b782f94de8c199eb)，已随此仓库提供。安装器对 `runtime-source.tar.gz` 中的源码应用仓库补丁，并将结果保存在各插件的 `runtime/` 目录。源码包或补丁变更时，安装器会打印旧运行时的备份路径。使用条款和第三方署名见[许可证目录](licenses/)。
