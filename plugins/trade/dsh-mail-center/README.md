# Mail center

English | [中文](README.zh.md)

The Web sidebar plugin mounts the inbox, composer, sending tasks, delivery records, and mailbox settings directly in Harness. The frontend and styles are in `runtime/frontend` and the mail API is in `runtime/backend`. The Host authenticates the owner before forwarding same-origin `/local-mail-center/` requests to the plugin API.

The `mail_center` MySQL database stores local mailboxes, messages, and drafts. The default configuration and key directory is `~/.dsh/mail-center/service`. Both plugins use the same local MySQL instance with separate accounts, databases, and service processes. Harness handles sign-in.

See the [installation guide](../README.md) for setup and port selection. After installation, run `npm --prefix . run build` in this directory to rebuild the sidebar assets.
