# 安装外贸工作台插件

[English](README.md) | 中文

安装后，Harness 侧边栏提供「邮件中心」「自动化获客」「客户管理」和「公司管理」。可选的[外贸管理后台](dsh-acquisition/admin/README.zh.md)用于管理公司账号、员工和模型配置。每位使用者从自己的空数据库开始。

## 首次安装

以下命令在 macOS 上验证过。准备 Git、Python 3.9 或更新版本、MySQL 服务端和命令行客户端（已测试 MySQL 9.6），以及符合项目要求的 Node.js 和 pnpm。Node.js 使用 24 系列的 24.22.3 或更新版本，或 26.13.1 及以上；pnpm 使用 11.28.5。确保终端可以执行 `node`、`npm`、`pnpm`、`mysqld` 和 `mysql`。

```sh
git clone https://github.com/1028huli/deepseek-harness.git
cd deepseek-harness
pnpm install --frozen-lockfile
pnpm run build:artifacts
python3 plugins/trade/setup/install.py
pnpm dsh web
```

打开启动时给出的本机登录链接。第一次打开会看到预览版说明。点击「继续」后，如果只想先看插件，可以点「添加 API Key」再选「稍后配置」。安装器会编译插件、初始化本机 MySQL、创建两套数据库账号、配对获客执行器，并把获客、邮件中心和公司管理插件注册到 Web 配置。日常启动只需在同一仓库目录执行 `pnpm dsh web`。插件按目录注册，安装后请保留这个目录。

需要天成教育企业登录页时，把上面的安装命令换成 `python3 plugins/trade/setup/install.py --company-admin`。安装器还会在专用的本机 MySQL 实例中创建 `trade_admin` 数据库，并把企业后台插件注册到 Web 配置。已有的企业后台配置会继续使用。启动 Web 后打开 `/trade-admin/login`。首次初始化会把平台账号和随机密码写入 `$DSH_HOME/trade-admin/platform-login.txt`。

## 第一次打开侧边栏

| 入口 | 可以做什么 |
| --- | --- |
| 邮件中心 | 在邮箱设置里绑定自己的收发件邮箱，再使用收件箱、草稿和发信任务。首次安装的邮件列表为空。 |
| 自动化获客 | 使用「搜客」或「自动流获客」。执行实时搜索前，请在本机安装并登录支持的 Codex CLI，准备 Chrome 和网络连接。运行自动流时保持页面打开。 |
| 公司管理 | 查看采集公司的档案、联系人和销售备注。 |
| 客户管理 | 搜客和自动流采集的新客户自动进入任务发起人的「我的客户」。客户确实不合适时选择「客户不合适」，自己谈不下来时可以退回公海池。成功发信后进入「沟通中」，可以继续记录成交、不合适和熟客状态，为熟客评 S/A/B/C 级。 |

## 数据目录与端口

获客库和邮件库在首次保存考试、佣金、订单、外贸单证、企业微信、WhatsApp、备忘与问题、导入导出任务的数据时，才创建对应模块的表。已有模块的表在启动时照常加载。

默认数据目录是 `~/.dsh`。`acquisition/service/mysql` 保存专用 MySQL 实例的数据，包括 `acquisition` 和 `mail_center` 两个数据库。`trade-install` 以及两个插件各自的 `service` 目录保存安装时生成的本机凭据。备份时请同时保管数据库和配置密钥。

安装器使用五个回环端口，依次是 MySQL（33318）、获客服务（5290）、邮件服务（5291）、浏览器服务（8942）和浏览器调试（8943）。如果这台电脑已经有一套工作台，可以在另一个克隆目录中设置独立的数据目录和端口，在同一个终端安装并启动第二套：

```sh
export DSH_HOME="$HOME/.dsh-trade-demo"
python3 plugins/trade/setup/install.py --ports 34918 25990 25991 28942 28943
pnpm dsh web --host 127.0.0.1 --port 23080
```

对同一套安装重复执行安装命令会保留原有凭据和数据。若首次安装检测到旧版插件数据，安装器会停下来；可用上面的独立目录方式试用。

## 源码与许可

宿主和侧边栏入口位于 [邮件中心](dsh-mail-center/) 和 [自动化获客](dsh-acquisition/)。两个插件直接挂载在 Harness 中。业务前后端和执行器来自 [GoodJob](https://github.com/huangguojia/GoodJob/tree/23b744551c52625e1dbc9e71b782f94de8c199eb)，已随此仓库提供。安装器将 `runtime-source.tar.gz` 的公共源码和各插件专属源码解包到相应的 `runtime/` 目录，可以在那里阅读、修改和重新构建。使用条款和第三方署名见[许可证目录](licenses/)。
