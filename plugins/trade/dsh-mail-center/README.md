# Mail center

English | [中文](README.zh.md)

The Web sidebar plugin mounts the inbox, composer, sending tasks, delivery records, and mailbox settings directly in Harness. The frontend and styles are in `runtime/frontend` and the mail API is in `runtime/backend`. The Host authenticates the owner before forwarding same-origin `/local-mail-center/` requests to the plugin API.

In Company Web, Personalize matches one recipient against visible company records and asks the company model for a draft. If there is no match, it generates a general draft. Rewriting an existing subject or body requires confirmation. Only the editable text and selected customer details go to the model. Attachments, signatures and quoted messages stay on the device. Changes made while waiting take precedence over the result.

Company Web reads delivery reports, response trends, campaign progress, mailbox risk, correspondence and Sent folder counts through the company API. Reports use the signed-in account. Team reports require tenant-wide communication access. Shared dashboard history requires an explicit binding and tenant-wide customer and communication access. Delivery totals count confirmed sends. The Sent folder counts synchronized mailbox copies, which can differ.

When you save a mailbox in Company Web, Mail center creates or updates your [Geeksend mailbox](https://www.geeksend.com/api/#mailbox_create) and checks SMTP and IMAP. One employee can have multiple addresses, each mapped to a distinct provider ID. Check verification status on the mailbox card and synchronized deliveries in Delivery records. SMTP delivery runs on this device.

Mail center explains credential use before saving. A dedicated company HTTPS endpoint forwards only the app password entered during that save to Geeksend. The company service excludes it from databases and logs. Routine sync covers binding settings, headers, delivery status, open and click counts and task progress. Bodies, attachments, drafts and AI conversations stay local. Enter the app password again on a new device.

For an existing mailbox, edit the account and enter the app password to start synchronization. If verification fails, correct the settings and save again. For an uncertain creation result the service queries the existing record to prevent duplicates. Ask the administrator to resolve conflicting ownership. Check sync status at `/trade-admin/sync`. Standalone installations retain local statistics and manual binding.

Allow HTTPS GET requests under `/trade-admin/api/desktop-sync/statistics/` for `reply-stats`, `logs`, `detail`, `overview`, `profile`, `plan`, `batch`, `contacts` and `journey`. These routes use company sessions and the existing delivery and mailbox synchronization APIs.

See the [installation guide](../README.md) for setup and port selection. After installation, run `npm --prefix . run build` in this directory to rebuild the sidebar assets.
