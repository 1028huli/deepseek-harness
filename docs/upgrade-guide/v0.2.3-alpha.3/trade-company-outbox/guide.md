---
kind: upgrade-guide
description: Company Web campaigns now require cloud verification and a locally bound SMTP mailbox.
---

# Company Web campaign delivery

English | [中文](guide.zh.md)

## Change

Company Web previously used a local Geeksend account for campaigns. The client now obtains customers, verification results and writing models from the company service. Mail center sends through SMTP on the originating device. The scheduler pauses existing campaigns that lack a confirmed company and sender. Standalone installations keep their previous delivery settings.

## Migration

1. Administrators should update the company service with the client, enable Geeksend verification and select a company model. Allow `POST /trade-admin/api/desktop-sync/inbox/geeksend` and acquisition jobs, history and public pool reviews under `/trade-admin/api/business/workbench/`.
2. Run `pnpm start`, sign in and bind a mailbox in Mail center on the sending device. For an existing mailbox, edit the account and reenter its app password. Saving relays the entered password to Geeksend through a dedicated company HTTPS endpoint. Confirm the mailbox card reports successful SMTP and IMAP verification.
3. In Customer management, verify that Outreach settings lists your sender and that customer addresses show cloud verification results. Check previous deliveries before resuming any paused campaign. Leave automatic sending off until you want to authorize new deliveries.
