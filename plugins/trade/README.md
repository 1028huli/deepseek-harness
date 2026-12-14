# Install the trade workspace plugins

English | [中文](README.zh.md)

Run `pnpm start` for Company Web at `http://127.0.0.1:23080/`. Sign in with a company account to access cloud data through the API and open Administration from the Harness sidebar.

## Prerequisites

These commands have been tested on macOS. Install Git, Python 3.9 or newer, the MySQL server and command-line client (tested with MySQL 9.6), and the Node.js and pnpm versions supported by Harness. Use Node.js 24.22.3 or later in the 24.x line, or 26.13.1 or later, and pnpm 11.28.5. Make sure your shell can find `node`, `npm`, `pnpm`, `mysqld`, and `mysql`.

## Company Web installation

```sh
git clone https://github.com/1028huli/deepseek-harness.git
cd deepseek-harness
pnpm start
```

Open [company sign-in](http://127.0.0.1:23080/) and enter the credentials issued by your administrator. Platform administrators open Administration → Company management to create a company and assign a company administrator. Company administrators can add employees in Employee management. The client uses the HTTPS API in the [repository settings](setup/company-web.json) to verify accounts and access authorized business data without cloud database credentials.

The first launch installs dependencies, builds the plugins, initializes local MySQL and creates `~/.dsh-trade-client`. This directory holds private local credentials, company sessions and local data. Keep it outside the repository and private to this installation. Use `pnpm start` on subsequent launches or `pnpm start --skip-build` to reuse the current build.

The first login binds the data directory to the company account. Use a separate directory for another account. Sending, message bodies, attachments, drafts and AI conversation history stay on the Mac. The company API shares mailbox bindings, headers, read status, delivery records, marketing progress and provider events. [Mail statistics](dsh-mail-center/README.md) come from the company API. Mailbox passwords stay on each Mac. Configure the mailbox on a Mac to download its message bodies there. Open `/trade-admin/sync` to view synchronization status.

## Local standalone installation

```sh
git clone https://github.com/1028huli/deepseek-harness.git
cd deepseek-harness
pnpm install --frozen-lockfile
pnpm run build:artifacts
python3 plugins/trade/setup/install.py
pnpm dsh web
```

Open the local sign-in link issued at launch. At the first-run preview notice, click Continue. To explore the plugins before configuring a model, choose Add API key and then Configure later. The installer builds the plugins, starts a dedicated local MySQL instance, provisions the database accounts, pairs the acquisition runner, and registers the plugins in the Web profile. To enable company and employee sign-in and the shared Knowledge base, run the installer with `--company-admin`. For subsequent launches, run `pnpm dsh web` from the same checkout. Keep the checkout in place because the profile links to its plugin directories.

## Apple Silicon company test build

Install the [Desktop packaging prerequisites](../../apps/desktop/packaging/README.md) and Python. Extract the MySQL Community Server 8.4 macOS ARM compressed TAR archive, then use its directory when staging the payload.

```sh
pnpm install --frozen-lockfile
export DSH_TRADE_DESKTOP_PAYLOAD="$(mktemp -d)/company-trade"
node plugins/trade/setup/prepare-desktop.mjs "$DSH_TRADE_DESKTOP_PAYLOAD" /path/to/mysql-8.4-macos-arm64 https://47.112.218.113
pnpm run package:desktop:mac:arm64:unsigned
```

Open the test DMG and copy DeepSeek Harness Trade into Applications. Sign in using the company account issued by your administrator. The client starts its own loopback MySQL and stops it when you quit the app.

## Windows company test build

Build from a short checkout path in a Windows x64 Developer PowerShell with the [Desktop packaging prerequisites](../../apps/desktop/packaging/README.md), Python, and Git for Windows' `patch.exe` on PATH. Extract the MySQL Community Server 8.4 Windows x64 noinstall ZIP. Use the x64 `Microsoft.VC143.CRT` redistribution directory from the C++ build tools.

Configure `apps/desktop/.env.windows` for a company test build with its own `DSH_DESKTOP_APP_ID` and the test policy origins required by Desktop packaging. Choose a new, absolute staging directory outside the checkout.

```powershell
pnpm install --frozen-lockfile
$env:DSH_TRADE_DESKTOP_PAYLOAD = 'C:\dsh-trade-payload'
node plugins/trade/setup/prepare-desktop.mjs $env:DSH_TRADE_DESKTOP_PAYLOAD 'C:\mysql-8.4-winx64' 'https://47.112.218.113' 'C:\path\to\Microsoft.VC143.CRT'
pnpm run package:desktop:win:x64:unsigned
```

The builder writes an internal test EXE in the [Windows target's unsigned output](../../apps/desktop/packaging/README.md). The installed client opens company sign-in and provisions its own MySQL accounts. MySQL listens on the loopback interface and stops when the client quits from the tray. The app's `workspace` data directory contains local settings, databases, and logs. Keep those files together when backing up the workspace.

## First use

| Sidebar entry | What you can do |
| --- | --- |
| Business dashboard | Select a metric to see customers. The dashboard uses Beijing time, counts each customer emailed today once, and counts each confirmed message once in the seven-day trend. Sent folder copies do not increase totals. Open the floating assistant to ask about workspace data. |
| Companies | Search companies collected by Customer acquisition and open a company to review its contacts and sales notes. |
| Mail center | Connect your own mailbox in mail settings to use the inbox, drafts, and sending tasks. The message list starts empty. |
| Customer acquisition | Search for leads or run an automated flow. For live searches, install and sign in to a supported Codex CLI and provide Chrome and network access. Keep the page open during automated flows. |
| Customers | Select collected leads for the public pool, then claim customers for follow-up. Successful sends move them to the communication stage. Record negotiations, unsuitable customers, and regular customers with S/A/B/C ratings. |
| Operations dashboard | Review quarterly goals, monthly close, procurement, contract reviews and the weekly report. |

## Data and ports

Company Web defaults to `~/.dsh-trade-client`. Standalone installations default to `~/.dsh`. The dedicated MySQL instance under `acquisition/service/mysql` stores the `acquisition` and `mail_center` databases. The `trade-install` directory and the two plugin `service` directories contain locally generated credentials. Back up the database and its configuration keys together.

The installer uses five loopback ports, in order, for MySQL (33318), acquisition (5290), mail (5291), the browser service (8942), and browser debugging (8943). To select other ports for a standalone installation, use a separate data directory.

```sh
export DSH_HOME="$HOME/.dsh-trade-demo"
python3 plugins/trade/setup/install.py --ports 34918 25990 25991 28942 28943
pnpm dsh web --host 127.0.0.1 --port 3080
```

Rerunning the installer preserves existing credentials and data. If a first installation encounters data from a legacy installation, it stops. Use the separate directory above to try the plugins alongside it.

## Source and licenses

The Host and sidebar entry points are in [Mail center](dsh-mail-center/) and [Customer acquisition](dsh-acquisition/). Both plugins mount directly in Harness. The migrated frontend, backend, and runner sources are derived from [GoodJob](https://github.com/huangguojia/GoodJob/tree/23b744551c52625e1dbc9e71b782f94de8c199eb) and ship with this repository. The installer applies repository patches to sources from `runtime-source.tar.gz` and saves the result in each plugin's `runtime/` directory. When the archive or patches change, the installer prints the backup path for the previous runtime. See the [license directory](licenses/) for terms and third-party attribution.
