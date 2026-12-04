# 邮件中心

[English](README.md) | 中文

DeepSeek Harness 的侧边栏插件。收件箱、写邮件、发信任务、发信明细和邮箱设置直接挂载在 Harness 主面板中。页面和样式位于 `runtime/frontend`，邮件接口位于 `runtime/backend`。浏览器请求 Harness 同源的 `/local-mail-center/`，宿主验证所有者身份后转发至插件 API。

本机邮箱、邮件和草稿保存在 MySQL 的 `mail_center` 库。连接配置和密钥位于 `~/.dsh/mail-center/service`。邮件中心与自动化获客共用本机 DSH 的 MySQL 实例，各自使用独立的数据库账户、业务库和服务进程。打开收件箱或写邮件时无需登录原 CRM。

首次安装和端口配置见[外贸插件安装指南](../README.zh.md)。完成安装后，在本目录执行 `npm --prefix . run build` 重建侧边栏资源。
