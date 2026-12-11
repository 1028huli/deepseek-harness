# Install the trade workspace plugins

English | [中文](README.zh.md)

Installation adds Business dashboard, Mail center, Customer acquisition, and Customers to the Harness sidebar. Each installation starts with its own empty databases.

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

Open the local sign-in link issued at launch. At the first-run preview notice, click Continue. To explore the plugins before configuring a model, choose Add API key and then Configure later. The installer builds the plugins, starts a dedicated local MySQL instance, provisions the database accounts, pairs the acquisition runner, and registers the plugins in the Web profile. To enable company and employee sign-in and the shared Knowledge base, run the installer with `--company-admin`. For subsequent launches, run `pnpm dsh web` from the same checkout. Keep the checkout in place because the profile links to its plugin directories.

## Company Web installation

Use the prerequisites above on a Mac, then start the company Web client.

```sh
git clone --branch feature/customer-management-geeksend --single-branch https://github.com/1028huli/deepseek-harness.git
cd deepseek-harness
pnpm run start:company-web
```

Open `http://127.0.0.1:23080/` and sign in with the company account issued by your administrator. The repository's [company Web settings](setup/company-web.json) supply the API origin, port, and plugins. The first start installs repository dependencies and initializes local MySQL and stores its credentials and company sessions under `~/.dsh-trade-client`. Set `DSH_HOME` to the existing data directory if you already use a custom path. Run `pnpm run start:company-web --skip-build` to reuse existing build artifacts.

The first login binds the data directory to the company account. Use a separate directory for another account. Sending, message bodies, attachments, and local statistics stay on the Mac. Mailbox bindings, incoming message headers, and read status are shared through the company API, along with send records, marketing progress, and provider open and stop signals. Mailbox passwords stay on each Mac. Configure the mailbox on a Mac to download its message bodies there. Open `/trade-admin/sync` to view synchronization status.

## First use

| Sidebar entry | What you can do |
| --- | --- |
| Business dashboard | Review today's customer acquisition, email verification, sends, replies, and the seven-day sending trend. Open the floating assistant to ask about workspace data. |
| Mail center | Connect your own mailbox in mail settings to use the inbox, drafts, and sending tasks. The message list starts empty. |
| Customer acquisition | Search for leads or run an automated flow. For live searches, install and sign in to a supported Codex CLI and provide Chrome and network access. Keep the page open during automated flows. |
| Customers | Select collected leads for the public pool, then claim customers for follow-up. Successful sends move them to the communication stage. Record negotiations, unsuitable customers, and regular customers with S/A/B/C ratings. |
| Knowledge base | Upload and manage documents in the company workspace. The assistant searches documents visible to the signed-in account and cites the sources it uses. |

## Data and ports

The default data directory is `~/.dsh`. The dedicated MySQL instance under `acquisition/service/mysql` stores the `acquisition` and `mail_center` databases. The `trade-install` directory and the two plugin `service` directories contain locally generated credentials. Back up the database and its configuration keys together.

The installer uses five loopback ports, in order, for MySQL (33318), acquisition (5290), mail (5291), the browser service (8942), and browser debugging (8943). To test a second installation on the same machine, use another checkout, select a separate data directory and ports, and launch in that shell.

```sh
export DSH_HOME="$HOME/.dsh-trade-demo"
python3 plugins/trade/setup/install.py --ports 34918 25990 25991 28942 28943
pnpm dsh web --host 127.0.0.1 --port 23080
```

Rerunning the installer preserves existing credentials and data. If a first installation encounters data from a legacy installation, it stops. Use the separate directory above to try the plugins alongside it.

## Source and licenses

The Host and sidebar entry points are in [Mail center](dsh-mail-center/) and [Customer acquisition](dsh-acquisition/). Both plugins mount directly in Harness. The migrated frontend, backend, and runner sources are derived from [GoodJob](https://github.com/huangguojia/GoodJob/tree/23b744551c52625e1dbc9e71b782f94de8c199eb) and ship with this repository. The installer applies repository patches to sources from `runtime-source.tar.gz` and saves the result in each plugin's `runtime/` directory. When the archive or patches change, the installer prints the backup path for the previous runtime. See the [license directory](licenses/) for terms and third-party attribution.
