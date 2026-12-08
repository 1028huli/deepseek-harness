# Mail center

English | [中文](README.zh.md)

The Web sidebar plugin mounts the inbox, composer, sending tasks, delivery records, and mailbox settings directly in Harness. The frontend and styles are in `runtime/frontend` and the mail API is in `runtime/backend`. The Host authenticates the owner before forwarding same-origin `/local-mail-center/` requests to the plugin API.

The `mail_center` MySQL database stores local mailboxes, messages, and drafts. The default configuration and key directory is `~/.dsh/mail-center/service`. Both plugins use the same local MySQL instance with separate accounts, databases, and service processes. Harness handles sign-in.

In mailbox settings, edit a sending account to set its daily limit for the first-contact queue (1–500 messages, default 50). Manually and automatically queued drafts share the allowance. Follow-up emails use the same allowance and wait for the original sender mailbox. For first-contact emails, when a mailbox reaches its limit, the queue uses the next enabled mailbox. When every mailbox is at capacity, deliveries resume on the next local calendar day. View delivery records and incoming replies in Mail center.

See the [installation guide](../README.md) for setup and port selection. After installation, run `npm --prefix . run build` in this directory to rebuild the sidebar assets.
