# 企业管理后台

[English](README.md) | 中文

Web 入口为 `/trade-admin/`。平台管理员可以开通公司、创建公司管理员、查看员工、调整人数上限和管理成员。公司管理员可以在本公司添加员工并分配业务员、销售经理或管理员角色。每个启用账号占一个名额，公司管理员也计入。停用员工会释放名额并使现有登录失效，重新启用时会再次检查名额。

DSH Web 侧栏与登录页、平台管理页共用天成教育标志。侧栏收起时显示红色图标。DSH Web 侧栏的「外贸工作台」使用同一端口的 `/trade-admin/`。平台管理员可以查看各公司总人数、启用人数和名额，并重置指定员工的密码。公司管理员可以管理本公司员工，业务员使用业务页面。新密码在开户或重置成功时显示。重置后，旧密码和现有登录会话立即失效。

## 员工工作台

公司员工使用后台创建的账号登录，可以打开客户管理、公司管理和自动化获客。公司管理显示采集的潜在客户公司资料，平台管理员的公司管理用于开户和名额。业务员查看本人数据，销售经理按部门权限查看，公司管理员查看本公司数据。客户、公司资料和采集记录写入同一个管理库。关键词搜客通过 AnySearch 找官网，再读取允许采集的公开页面。也可直接填写一个 HTTPS 公司官网。员工在获客页查看新增、重复和无法核实的数量。采集到的新客户归发起人，同公司已有对应域名的客户保留原负责人。

设置 `TRADE_ANYSEARCH_API_KEY` 可使用指定的搜索账号。未设置时使用 AnySearch 匿名低频搜索。Web 获客阶段是关键词搜客与公开官网核实，官网信息用于跟进，完整 CLI 背调仍在本机插件中。

DSH 左下角账号菜单和「设置 → 账号设置」使用与外贸工作台相同的公司账号。员工验证当前密码后可以修改登录邮箱和密码。平台账号如果配置了专用登录名，继续使用该登录名。修改账号信息后，当前浏览器收到新会话，其他会话失效。DSH 左侧为公司管理员显示「员工管理」，为平台管理员显示「所有员工」。平台管理员可以跨公司搜索和管理成员。

业务看板可以读取同一部署的客户管理与邮件中心数据。在私有目录 `$DSH_HOME/trade-admin` 中配置 `dashboard-source.json`，填写 `tenantId`、`memberIds`、`sourceOwner`、`sourceTeam` 和 `mailboxId`，重启后生效。指定成员需有公司级客户和通信读取权限。回复还需要公司级通信发送权限，邮件从对应的邮件中心邮箱发出。发送确认后，待回复列表立即更新。发送结果待核对时，从邮件中心确认原邮件的发送记录。

点击业务看板右下角的天成标志打开外贸 AI 助手。底部默认使用「对话模式」，模型为 CodeBuddy。助手会按问题自动调用首封开发信、未回复跟进及已回复跟进 Skill。「读写模式」可在用户确认标题后将回答另存成个人资料。业务数字和知识库引用按当前账号权限读取。当前工作台配置的本机 CodeBuddy Runner 需要在线才能处理模型问答。

从 DSH 左侧或外贸工作台导航打开「知识库」。支持上传 PDF、DOCX、TXT、MD 和 CSV，单份最多 5 MB，PDF 需有可提取的文字。资料可设为仅自己、所在部门或全公司。发布共享资料需要对应的资料管理权限。搜索、原件下载和助手引用使用相同的可见范围，归档资料可以由有管理权限的成员恢复。

## 账号与模型

天成教育登录页 `/trade-admin/login` 支持公司开通的邮箱或用户名。平台管理员登录后进入平台管理 `/trade-admin/platform`，公司管理员进入企业工作台 `/trade-admin/company`，销售经理和业务员进入员工工作台 `/trade-admin/workspace`。企业及员工工作台按所属公司和角色展示业务数据。本机所有者可以通过 DSH 私有启动链接进入原生工作区，在原生工作区退出后也可重新登录。

平台管理员在「设置 → 模型 → 我的模型」管理自己使用的提供商和默认模型。在同一分区选择公司后可以添加该公司的共享模型，并将一个启用的模型「设为公司默认」。新对话自动选用该模型。在 Harness 内点击「公司管理 → 配置模型」会打开同一个设置分区，并自动选中对应公司。独立外贸工作台也提供公司模型管理。公司管理员和普通员工都可以在「模型设置」添加自己的 OpenAI 兼容提供商，并在对话里选择使用。员工在一条会话中切换模型的操作只对该会话生效。配置信息包括公网 HTTPS 地址、模型 ID 和 API 密钥。MySQL 保存的是带认证的密文。备份数据库时一起保管私有文件 `$DSH_HOME/trade-admin/model-key`。编辑时留空会保留当前密钥，更换 API 地址时需要重填密钥。员工可在对话的模型选择菜单中直接打开个人提供商表单。

外贸 Web 配置从侧栏直接打开「插件管理」。页面右上角的「添加插件」可以创建插件。原生 Web 的「设置 → 模型」复用 Harness 的内联自定义提供商表单，通过外贸后台读取和写入同一份 MySQL 配置。企业配置支持公网 HTTPS 的 OpenAI Chat Completions 接口，每条配置填写一个模型 ID。原生模型选择器需要本机所有者的 Web 访问权限和有效的外贸工作台登录。退出登录会清空可用模型并取消进行中的模型请求。原生会话通过公司和个人模型发送文本、调用工具。独立运行的获客服务使用自己的配置。

公司管理员在「火山技能密钥」中分别配置 Seedream 图片和 Seedance 视频的火山方舟 Agent Plan 密钥。平台管理员可在「公司管理」的公司行内管理该公司密钥，也可在「账号设置」配置平台账号自己的两把密钥。员工使用本公司配置，平台账号使用自己的配置。后台以 AES-256-GCM 加密后写入 MySQL，页面只显示配置状态。更换或移除密钥在下一次服务请求时生效。原生工作台对话授权已安装的技能使用本机转发服务，由后台向火山发送对应密钥。视频任务列表按公司或平台账号显示通过该服务创建的任务。

## 本机启动

先按[工作台安装说明](../../README.zh.md)准备获客运行时和 npm 依赖。将 `DSH_HOME` 指向独立配置目录，设置 `TRADE_ADMIN_DATABASE_URL` 指向后台专用的空 MySQL 数据库，在仓库根目录执行：

```sh
node plugins/trade/dsh-acquisition/admin/setup.mjs
pnpm dsh plugin --profile web add "$PWD/plugins/trade/dsh-acquisition/admin"
pnpm dsh web --host 127.0.0.1 --port 3080 --no-open
```

打开 `http://127.0.0.1:3080/trade-admin/`。首次初始化会将平台账号和随机初始密码写入 `$DSH_HOME/trade-admin/platform-login.txt`。初始化前可设置 `TRADE_ADMIN_EMAIL` 指定登录邮箱。后台从 `$DSH_HOME/trade-admin/database.json` 读取数据库配置。两个文件均需妥善保管。安装后请保留插件旁的获客运行时目录。

管理后台支持为一个现有平台账号指定登录名。在私有 `database.json` 中设置 `platformLogin`，包含登录名 `alias` 和平台账号 ID `userId`。该平台用户使用设置的登录名登录，公司员工继续使用邮箱。

服务器部署时仅通过 HTTPS 反向代理公开 `/trade-admin/` 路径，设置 `TRADE_ADMIN_HTTPS=1`，将 DSH 宿主管理入口与 MySQL 保留在私有网络。已有后台需要重新运行初始化命令，以补建业务、公司默认模型和平台账号默认模型所需的表。各公司的账号和业务数据存于同一个管理库。桌面客户端及单人获客插件仍使用各自的本机身份。

执行 MySQL 名额回归时，将 `TRADE_ADMIN_TEST_URL` 指向一次性测试后台，将 `TRADE_ADMIN_TEST_LOGIN_FILE` 指向该后台的平台登录文件，运行 `node --test plugins/trade/dsh-acquisition/admin/management.test.mjs`。每次运行会在测试库开通两家测试公司。

设置 `TRADE_ADMIN_TEST_ACQUISITION_SITE` 后，回归还会让两家公司的员工分别采集这个公开 HTTPS 官网，检查记录归属、同公司去重和跨公司写入拒绝。

## 企业客户端接口

在服务器私有的 `trade-admin/database.json` 中设置 `desktopSync` 为 `true`。通过 HTTPS 开放已有的 `/trade-admin/api/login`、`/trade-admin/api/account`、`/trade-admin/api/logout`，以及 `/trade-admin/api/desktop-sync/` 和 `/trade-admin/desktop-hooks/geeksend/`。客户端复用企业会话，同步数据按登录公司和员工隔离。公司管理员在 `/trade-admin/sync` 获取专属回调地址，并配置本公司 Geeksend 的打开、退订和投诉订阅。请把回调地址当作凭据保管。SMTP、IMAP 和 Geeksend 发件配置留在电脑。企业接口无法核对退订时，Geeksend 发信会等待。重试同步记录不会重发邮件。

API 客户端复用公司登录、账号设置和员工管理界面。 新浏览器打开本机 Web 地址时进入公司登录页，登录成功后建立本机浏览器会话。在 HTTPS 网关放行 [desktop-api-routes.mjs](desktop-api-routes.mjs) 声明的管理路由，并为公司业务看板放行 `GET /trade-admin/api/business/dashboard`。公司服务器沿用原有的角色权限检查。此接口范围不包含知识库。

在 HTTPS 代理开放 `/trade-admin/api/desktop-sync/inbox/` 下的收件接口：`GET` 用于 `bindings`、`folders`、`messages` 和 `messages/:id`，`POST` 用于 `import` 和 `messages/:id/read`。每次 `import` 请求最多接收 256 KiB 的邮箱绑定和收件头。服务端按登录的公司和员工保存数据。

侧栏的公司管理、客户管理和自动化获客使用 HTTPS 接口 `/trade-admin/api/business/workbench/`。在网关放行 GET、POST、PUT、PATCH 和 DELETE 请求。源数据访问沿用现有看板绑定，并检查操作要求的公司角色权限。登录账号必须匹配绑定的公司与员工名单。Excel 导入的 JSON 请求上限为 12 MiB。发信在客户端完成。
