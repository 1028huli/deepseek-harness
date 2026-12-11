---
kind: upgrade-guide
description: The Trade workspace bundle uses company credentials in the DSH Web account menu.
---

# Company sign-in in the DSH account menu

English | [中文](guide.zh.md)

## Change

Installing the Trade workspace bundle places the company account launcher in the bottom-left settings slot and uses the same sign-in as the Trade workspace. On Web profiles with the bundle enabled, company and personal model configurations replace the official DeepSeek sign-in and profile-level API settings for native conversations. Existing conversations with an older provider selected need a model from the Trade catalog for their next request. Administration replaces the Trade workspace and Employee management sidebar entries and is visible to administrators.

## Migration

1. For an existing administration database, run `node plugins/trade/dsh-acquisition/admin/setup.mjs` with the existing `DSH_HOME` and `TRADE_ADMIN_DATABASE_URL`. Restart Web and open the private DSH launch link.
2. If prompted at `/trade-admin/login`, enter the company account provisioned by your administrator. The native workbench opens after company sign-in and returns to this page on sign-out.
3. Open Settings and select Account settings to update your login details. Verify that your company user name appears in the launcher.
4. In Company management → Configure models, select Set as company default beside an enabled model. Start a new conversation with a company account to verify that the default is selected. Platform administrators can add their own provider and default under Settings → Models → My models.
5. On the loopback company client, replace bookmarks for `/trade-admin/platform`, `/trade-admin/company`, or `/trade-admin/workspace` with `/`. Sign in and open Administration in the DSH sidebar. Platform administrators see the platform company directory, and company administrators see their company’s employee management page. The browser address stays at `/`.
