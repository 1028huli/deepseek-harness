# Install the trade workspace plugins

English | [中文](README.zh.md)

The installer adds Mail center, Customer acquisition, Customers, and Companies to the Harness sidebar. The optional [trade administration plugin](dsh-acquisition/admin/README.md) manages company accounts, staff, and model settings. Each installation starts with its own empty databases.

## First installation

These commands have been tested on macOS. Install Git, Python 3.9 or newer, the MySQL server and command-line client (tested with MySQL 9.6), and the Node.js and pnpm versions supported by Harness. Use Node.js 24.22.3 or later in the 24.x line, or 26.13.1 or later, and pnpm 11.28.5. Make sure your shell can find `node`, `npm`, `pnpm`, `mysqld`, and `mysql`.

```sh
git clone https://github.com/1028huli/deepseek-harness.git
cd deepseek-harness
pnpm install --frozen-lockfile
pnpm run build:artifacts
python3 plugins/trade/setup/install.py
pnpm dsh web
```

Open the local sign-in link issued at launch. At the first-run preview notice, click Continue. To explore the plugins before configuring a model, choose Add API key and then Configure later. The installer builds the plugins, starts a dedicated local MySQL instance, provisions two database accounts, pairs the acquisition runner, and registers the acquisition, mail, and company directory plugins in the Web profile. For subsequent launches, run `pnpm dsh web` from the same checkout. Keep the checkout in place because the profile links to its plugin directories.

For the Tiancheng Education company sign-in page, run `python3 plugins/trade/setup/install.py --company-admin` in place of the installation command above. This also creates the `trade_admin` database in the dedicated local MySQL instance and registers the company administration plugin in the Web profile. An existing company administration configuration is reused. After starting Web, open `/trade-admin/login`. First-time setup saves the platform account and generated password in `$DSH_HOME/trade-admin/platform-login.txt`.

## First use

| Sidebar entry | What you can do |
| --- | --- |
| Mail center | Connect your own mailbox in mail settings to use the inbox, drafts, and sending tasks. The message list starts empty. |
| Customer acquisition | Search for leads or run an automated flow. For live searches, install and sign in to a supported Codex CLI and provide Chrome and network access. Keep the page open during automated flows. |
| Companies | Review collected companies, contacts, and sales notes. |
| Customers | New search and flow customers are assigned to the task owner. Mark an unsuitable customer or return a customer you cannot win to the public pool for others to claim. Successful sends move them to the communication stage. Record negotiations, unsuitable customers, and regular customers with S/A/B/C ratings. |

## Data and ports

The acquisition and mail databases create tables for exams, commissions, orders, trade documents, WeCom, WhatsApp, notes, and import/export jobs on the first saved record in each module. Existing module tables are loaded at startup.

The default data directory is `~/.dsh`. The dedicated MySQL instance under `acquisition/service/mysql` stores the `acquisition` and `mail_center` databases. The `trade-install` directory and the two plugin `service` directories contain locally generated credentials. Back up the database and its configuration keys together.

The installer uses five loopback ports, in order, for MySQL (33318), acquisition (5290), mail (5291), the browser service (8942), and browser debugging (8943). To test a second installation on the same machine, use another checkout, select a separate data directory and ports, and launch in that shell.

```sh
export DSH_HOME="$HOME/.dsh-trade-demo"
python3 plugins/trade/setup/install.py --ports 34918 25990 25991 28942 28943
pnpm dsh web --host 127.0.0.1 --port 23080
```

Rerunning the installer preserves existing credentials and data. If a first installation encounters data from a legacy installation, it stops. Use the separate directory above to try the plugins alongside it.

## Source and licenses

The Host and sidebar entry points are in [Mail center](dsh-mail-center/) and [Customer acquisition](dsh-acquisition/). Both plugins mount directly in Harness. The migrated frontend, backend, and runner sources are derived from [GoodJob](https://github.com/huangguojia/GoodJob/tree/23b744551c52625e1dbc9e71b782f94de8c199eb) and ship with this repository. The installer extracts shared and plugin-specific sources from `runtime-source.tar.gz` into each plugin's `runtime/` directory for inspection, editing, and rebuilding. See the [license directory](licenses/) for terms and third-party attribution.
