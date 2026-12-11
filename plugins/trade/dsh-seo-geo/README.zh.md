# 企业网站 SEO / GEO

[English](README.md) | 中文

插件在 DSH Web 侧栏提供站点体检、修复任务和运行历史。当前版本面向本机所有者。添加站点时可保存站点名称、目标市场和内容语言。

## 安装

在 Harness 仓库根目录执行：

```sh
npm ci --prefix plugins/trade/dsh-seo-geo --ignore-scripts
pnpm dsh plugin --profile web add link:./plugins/trade/dsh-seo-geo
pnpm dsh web
```

## 使用

添加公开官网并运行体检。报告按页面展示检查结果和证据，可从单条发现点「立即修复」，查看针对该页面的步骤和可用代码。应用并发布后，可直接复查该页面，也可另外保存修复任务。只有同一个检查项在复查中通过，任务才标记为已验证。「页面描述」修复页会重新读取该页的公开 HTML，根据实际正文生成可编辑的摘要，支持复制纯文本或 HTML 标签。历史检查可重复查看；关闭面板不影响检查。数据保存在 `$DSH_HOME/seo-geo/seo-geo.sqlite`，默认 DSH 数据目录为 `~/.dsh`。

站点检查包含入口页面和最多九个同站点页面。插件从默认站点地图、robots.txt 声明的站点地图和站点地图索引发现 URL，样本不足时补充首页的站内链接。每次最多读取五份站点地图。检查基于服务器返回的 HTML。抓取策略按 robots.txt 文本判读，实际爬虫的访问情况需看站点日志。JSON-LD 规则检查解析结果，hreflang 规则检查声明格式和重复项。

当本机 DNS 仅返回代理常用的虚拟地址时，插件通过 Cloudflare DNS over HTTPS 解析公开地址，提交的数据是待检查的网站域名。请求固定使用校验过的地址，每次跳转重新核对站点范围和公网地址。报告记录实际抓取页数和失败原因。任务执行需要 DSH Host 在线，未完成的运行在 Host 重新启动后继续，已保存的页面保留。

基础站点体检可以在没有模型账号或第三方 SEO 凭据的情况下使用。关键词、GSC、竞品研究和 GEO 采样需要相应的数据源凭据。

## 数据研究与监测

在插件的「数据连接」配置凭据。凭据写入当前 DSH 环境的凭据存储，报告、内容任务和 GEO 监测问题写入 SEO 插件的 SQLite 数据库。页面不会返回 API 密码或服务账号私钥。

- **DataForSEO**：用 [API Access](https://app.dataforseo.com/api-access) 中的 API 登录名和密码。工作台通过 [官方 MCP Server](https://github.com/dataforseo/mcp-server-typescript) 请求关键词概览、Google 自然 SERP、竞品估算自然流量、排名关键词，以及 ChatGPT 搜索与 Gemini 的回答和引用。关键词、排名和竞品流量为第三方数据，竞品流量为估算。查询可能计费；相同的关键词、SERP 和竞品查询在 24 小时内复用本地结果。
- **Search Console**：在 Google Cloud 项目中启用 Search Console API，使用服务账号 JSON，并在目标 Search Console 站点中为该账号授予读取权限。读取授权属性后，在「GSC 与内容机会」中选择日期、国家和设备，拉取查询词与页面的组合数据。每次最多读取 2,500 行。可从机会条目创建本地内容任务。CTR 参考来自当前批次同排名区间的其他查询，样本不足时不显示参考值。
- **GEO**：保存问题后可以手动重复采样，也可以明确启用每天或每周的计费采样。重复样本按问题、平台、地区和语言对比。引用来源使用服务商回答中的 sources 字段。失败不计入成功样本；引用率是当前样本的观测结果。DSH 离线期间不执行，恢复后只提交一次到期采样。

更新已有插件时先在仓库根目录运行 `npm ci --prefix plugins/trade/dsh-seo-geo --ignore-scripts` 安装本插件依赖，再重启对应的本地 DSH Web 实例。

## 五步技能

在右上角「五步技能」点击「带入对话」，或在 DSH 对话框以对应命令开头。要从插件带入草稿，当前 DSH 需已打开或最近使用过一个工作区。运行技能需要当前会话已连接模型。

| 命令 | 用法 |
|---|---|
| `/seo-crawl-access` | 检查爬虫用途和访问、关键页索引指令与 CDN 证据。 |
| `/seo-query-intent` | 从 GSC 查询与页面数据归组搜索意图、主词和自然问题。 |
| `/seo-competitor-gap` | 对照同市场 Google SERP 与 AI 引用样本，生成内容差距清单。 |
| `/seo-answer-first` | 提供文章或公开 URL，改写小标题和每节的首句。 |
| `/seo-entity-schema` | 提供企业和产品资料，生成可审阅的 JSON-LD 并核对外部实体链接。 |

前三项从当前站点的现有报告提取有限的证据放入对话草稿。查看并编辑草稿后，由用户发送；点击技能时不会自行发起 DataForSEO 查询。后两项由用户在草稿补充文章、产品或公司资料。用户也可以在对话中直接提供已有报告或文件。
