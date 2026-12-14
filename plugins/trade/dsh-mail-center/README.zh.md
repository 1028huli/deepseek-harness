# 邮件中心

[English](README.md) | 中文

DeepSeek Harness 的侧边栏插件。收件箱、写邮件、发信任务、发信明细和邮箱设置直接挂载在 Harness 主面板中。页面和样式位于 `runtime/frontend`，邮件接口位于 `runtime/backend`。浏览器请求 Harness 同源的 `/local-mail-center/`，宿主验证所有者身份后转发至插件 API。

企业版通过公司账号读取发信明细、回流分析、自动发信进度、邮箱风险、客户往来和已发送文件夹计数。服务器按账号汇总，查看全公司明细需要公司级通信读取权限。历史看板数据只对已绑定且具备公司级客户和通信读取权限的成员可见。发送量仅统计已确认发出的邮件，已发送文件夹统计邮箱同步的副本，两者可能不同。

客户端同步邮件头、投递状态、打开和点击计数、任务进度，不上传正文、附件、草稿、邮箱授权码或 AI 对话。其他设备可以查看已同步的数字，发信和任务控制仍由原设备执行。同步有延迟，可在 `/trade-admin/sync` 查看最近一次同步结果。独立安装继续使用本机统计。

部署时允许 HTTPS GET 访问 `/trade-admin/api/desktop-sync/statistics/` 下的 `reply-stats`、`logs`、`detail`、`overview`、`profile`、`plan`、`batch`、`contacts` 和 `journey`。沿用公司会话鉴权和现有的投递记录、邮箱同步接口。

首次安装和端口配置见[外贸插件安装指南](../README.zh.md)。完成安装后，在本目录执行 `npm --prefix . run build` 重建侧边栏资源。
