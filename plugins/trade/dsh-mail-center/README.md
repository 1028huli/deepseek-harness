# Mail center

English | [中文](README.zh.md)

The Web sidebar plugin mounts the inbox, composer, sending tasks, delivery records, and mailbox settings directly in Harness. The frontend and styles are in `runtime/frontend` and the mail API is in `runtime/backend`. The Host authenticates the owner before forwarding same-origin `/local-mail-center/` requests to the plugin API.

Company Web reads delivery reports, response trends, campaign progress, mailbox risk, correspondence and Sent folder counts through the company API. Reports use the signed-in account. Team reports require tenant-wide communication access. Shared dashboard history requires an explicit binding and tenant-wide customer and communication access. Delivery totals count confirmed sends. The Sent folder counts synchronized mailbox copies, which can differ.

The client synchronizes headers, delivery status, open and click counts and task progress. Message bodies, attachments, drafts, mailbox credentials and AI conversations stay local. Other devices can view synchronized statistics. Sending and task controls stay on the originating device. Check the last synchronization result at `/trade-admin/sync`. Standalone installations use local statistics.

Allow HTTPS GET requests under `/trade-admin/api/desktop-sync/statistics/` for `reply-stats`, `logs`, `detail`, `overview`, `profile`, `plan`, `batch`, `contacts` and `journey`. These routes use company sessions and the existing delivery and mailbox synchronization APIs.

See the [installation guide](../README.md) for setup and port selection. After installation, run `npm --prefix . run build` in this directory to rebuild the sidebar assets.
