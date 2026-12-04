# Customer acquisition

English | [中文](README.zh.md)

This Web sidebar plugin includes lead search, automated acquisition flows, customer management, and outreach tasks. Page templates, styles, and business logic are under `runtime/frontend`, with the API and runner under `runtime/backend` and `runtime/goodjob-runner`. The frontend mounts in the Harness main panel using Shadow DOM and calls the same-origin `/local-acquisition/` endpoint.

## Local operation

Launch the Web profile with the plugin installed. Opening Customer acquisition starts the local API and runner. By default, MySQL configuration and the working directory are under `~/.dsh/acquisition/service`, with data in the `acquisition` database. The plugin runs independently of the original CRM services. Live searches require a configured local Codex CLI and network access. Keep the page open while an automated flow runs.

## Customer follow-up

Open Customers to switch between collected leads, the public pool, and your customers. Collected records retain sources and contacts. Edit a record, convert it to a customer, or place it in the public pool. Link a similar profile or create another one. Customers created manually go directly to your list. A public profile shows its history and can be claimed. Returning it requires a reason. Both operations check the ownership version.

Each profile shows notes, reminders, sends and replies, stage changes, and ownership history. Ownership and sales stages are independent. Queued recipients appear as scheduled. A successful send or a manually recorded send moves the record into communication. Subsequent stages include unsuitable, negotiating, and regular, with S/A/B/C ratings for regular customers. Reply filters use delivery logs and matching email headers. The mail integration uses column-level read permissions.

Harness uses the configured business account as the current owner.

## Build

See the [installation guide](../README.md) for setup and port selection. After installation, run `npm --prefix . run build` here to rebuild sidebar assets and `npm --prefix . test` to verify follow-up stages and delivery history.
