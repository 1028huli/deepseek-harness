"""Install the trade workspace plugins and initialize an isolated MySQL instance."""
import argparse
import contextlib
import fcntl
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import tempfile
from urllib.parse import urlsplit

from prepare import prepare, ROOT, PLUGINS

HOME = Path(os.environ.get('DSH_HOME', Path.home() / '.dsh')).expanduser().resolve()
ACQ = HOME / 'acquisition' / 'service'
MAIL = HOME / 'mail-center' / 'service'
STATE = HOME / 'trade-install'
ADMIN = HOME / 'trade-admin'
ADMIN_PLUGIN = ROOT / 'dsh-acquisition' / 'admin'
DESKTOP_PLUGIN = ROOT / 'dsh-acquisition' / 'desktop'
KEYS = """JWT_SECRET PLATFORM_MFA_ENCRYPTION_KEY PROVIDER_CREDENTIAL_KEY GOODJOB_WEBSITE_LEADS_SECRET
AGENT_JOB_ENCRYPTION_KEY TRADE_OBSERVATION_CURSOR_SECRET MARKET_OPPORTUNITY_CURSOR_SECRET
PROSPECT_RUN_IDEMPOTENCY_SECRET PROSPECT_RUN_CURSOR_SECRET PROSPECT_EXECUTION_CLAIM_SECRET
INTEGRATION_CREDENTIAL_KEY ORGANIZATION_IDENTITY_MASTER_SECRET PROSPECT_SOURCE_RAW_ENVELOPE_SECRET
PROSPECT_COVERAGE_MASTER_SECRET EMAIL_TRACKING_SECRET""".split()
GRANTS = {
    'customers': 'acquisition_contacts_json,email,id,owner_id,team_id',
    'leads': 'email,id,owner_id,team_id',
    'mail_center_messages': 'direction,folder_kind,from_address,in_reply_to,message_id,owner_id,sent_at,snippet,subject,team_id',
    'outbound_email_logs': 'bounced_at,dispatch_status,entity_id,entity_type,message_id,open_count,owner_id,recipient,replied_at,request_id,sent_at,source,subject,team_id',
    'prospect_outreach_batches': 'batch_status,items_json,owner_id,team_id',
    'prospect_outreach_plans': 'items_json,owner_id,plan_status,target_json,team_id',
    'website_opportunities': 'contact_info,extracted_contacts_json,id,owner_id,team_id',
}


def private_file(path, text):
    with tempfile.NamedTemporaryFile('w', dir=path.parent, delete=False) as file:
        file.write(text)
    os.replace(file.name, path)


def sql(statement, capture=False):
    return subprocess.run(['mysql', '--defaults-extra-file=' + str(STATE / 'admin.cnf'), '-BN'],
                          input=statement, text=True, stdout=subprocess.PIPE if capture else None,
                          check=True).stdout


def create_database(name, password):
    login = 'trade_' + name
    sql(f"CREATE DATABASE IF NOT EXISTS {name} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;\n"
        f"CREATE USER IF NOT EXISTS '{login}'@'127.0.0.1' IDENTIFIED BY '{password}';\n"
        f"GRANT ALL ON {name}.* TO '{login}'@'127.0.0.1';")


def initialize_database(state):
    admin = STATE / 'admin.cnf'
    sock = ACQ / 'mysql.sock'
    datadir = ACQ / 'mysql'
    private_file(admin, f"[client]\nuser=root\npassword={state['root']}\nprotocol=SOCKET\nsocket={sock}\n")
    if not datadir.exists():
        with tempfile.TemporaryDirectory(dir=ACQ) as temp:
            staging = Path(temp) / 'mysql'
            subprocess.run(['mysqld', '--no-defaults', '--initialize-insecure', '--datadir=' + str(staging)], check=True)
            staging.rename(datadir)
    if not sock.exists():
        first_boot = not (STATE / 'initialized').exists()
        init = STATE / 'first-boot.sql'
        options = []
        if first_boot:
            private_file(init, f"ALTER USER 'root'@'localhost' IDENTIFIED BY '{state['root']}';\n")
            options = ['--init-file=' + str(init)]
        try:
            subprocess.run(['mysqld', '--no-defaults', '--daemonize', '--bind-address=127.0.0.1',
                            '--port=' + str(state['ports'][0]), '--socket=' + str(sock), '--datadir=' + str(datadir),
                            '--pid-file=' + str(ACQ / 'mysql.pid'), '--log-error=' + str(ACQ / 'mysql.log'),
                            '--skip-log-bin', '--mysqlx=OFF', '--local-infile=OFF', *options], check=True)
        finally:
            init.unlink(missing_ok=True)
    actual = Path(sql('SELECT @@datadir', capture=True).strip()).resolve()
    if actual != datadir.resolve():
        raise RuntimeError('MySQL data directory mismatch')
    (STATE / 'initialized').touch(mode=0o600)
    for name in ('mail_center', 'acquisition'):
        create_database(name, state[name])


def configure(state):
    db_port, acq_port, mail_port, browser_port, debug_port = state['ports']
    for kind, directory, db, port in [('mail-center', MAIL, 'mail_center', mail_port),
                                       ('acquisition', ACQ, 'acquisition', acq_port)]:
        runtime = ROOT / ('dsh-' + kind) / 'runtime'
        config = directory / 'config.json'
        if not config.exists():
            env = {key: secrets.token_hex(32) for key in KEYS}
            address = f'http://127.0.0.1:{port}'
            env.update(CRM_JWT_SECRET=env['JWT_SECRET'], NODE_ENV='production',
                       CRM_STORE='mysql', APP_DATABASE_PROFILE='production', PORT=str(port), BACKEND_HOST='127.0.0.1',
                       DATABASE_URL=f"mysql://trade_{db}:{state[db]}@127.0.0.1:{db_port}/{db}",
                       CRM_BASE_URL=address, WEB_ORIGIN=address, CORS_ORIGINS=address)
            if kind == 'acquisition':
                env['INBOUND_MAIL_ENABLED'] = 'false'
            private_file(config, json.dumps(dict(owner='u_superadmin', team='europe', env=env,
                         mysqld=shutil.which('mysqld'), mysqlHome=str(ACQ),
                         browserPort=browser_port, debugPort=debug_port), indent=2) + '\n')
        if kind == 'acquisition':
            (directory / 'workspace').mkdir(exist_ok=True)
        subprocess.run(['node', '--import', 'tsx/esm', str(ROOT / 'setup/configure-runtime.mjs'),
                        str(runtime), str(directory), kind], cwd=runtime, check=True)
    for table, columns in GRANTS.items():
        sql(f"GRANT SELECT ({columns}) ON mail_center.{table} TO 'trade_acquisition'@'127.0.0.1'")


def configure_company_admin(state, state_path):
    config = ADMIN / 'database.json'
    configured_uri = None
    if config.exists():
        configured_uri = json.loads(config.read_text()).get('uri')
        if not isinstance(configured_uri, str) or not configured_uri:
            raise RuntimeError(f'Company administration database URI is missing in {config}.')

    password = state.get('trade_admin')
    if not password and configured_uri is None:
        password = secrets.token_hex(32)
        state['trade_admin'] = password
        private_file(state_path, json.dumps(state))

    local_uri = (
        f"mysql://trade_trade_admin:{password}@127.0.0.1:{state['ports'][0]}/trade_admin"
        if password else None
    )
    if configured_uri is not None and configured_uri != local_uri:
        if not (ADMIN / 'model-key').is_file():
            raise RuntimeError(f'Complete the existing company administration setup in {ADMIN} before installing the plugin.')
        return

    create_database('trade_admin', password)
    subprocess.run(['node', str(ADMIN_PLUGIN / 'setup.mjs')], cwd=ROOT.parents[1], check=True,
                   env={**os.environ, 'DSH_HOME': str(HOME), 'TRADE_ADMIN_DATABASE_URL': local_uri})


def install(ports, skip_build, company_admin, server):
    path = STATE / 'instance.json'
    if path.exists():
        state = json.loads(path.read_text())
        if ports and state['ports'] != ports:
            raise RuntimeError('This installation already uses other ports.')
    else:
        if ACQ.exists() or MAIL.exists():
            raise RuntimeError('Existing plugin data found. The fresh-install command does not adopt existing databases.')
        ports = ports or [33318, 5290, 5291, 8942, 8943]
        if len(set(ports)) != len(ports):
            raise ValueError('Each service needs a different port.')
        with contextlib.ExitStack() as stack:
            for port in ports:
                check = stack.enter_context(socket.socket())
                check.bind(('127.0.0.1', port))
        state = {key: secrets.token_hex(32) for key in ('root', 'acquisition', 'mail_center')}
        state['ports'] = ports
        private_file(path, json.dumps(state))
    if not skip_build:
        prepare()
    for directory in (ACQ, MAIL):
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    initialize_database(state)
    configure(state)
    plugins = [ROOT / name for name in (*PLUGINS, 'dsh-trade-dashboard')]
    company_directory = ROOT / 'dsh-companies'
    if (company_directory / 'package.json').is_file():
        plugins.insert(-1, company_directory)
    if company_admin:
        configure_company_admin(state, path)
        plugins.append(ADMIN_PLUGIN)
    if server:
        if (ADMIN / 'database.json').exists():
            raise RuntimeError('Use a separate DSH_HOME for the company desktop profile.')
        ADMIN.mkdir(mode=0o700, parents=True, exist_ok=True)
        private_file(ADMIN / 'desktop.json', json.dumps({'server': server}) + '\n')
        plugins.append(DESKTOP_PLUGIN)
    for plugin in plugins:
        subprocess.run(['pnpm', 'dsh', 'plugin', '--profile', 'web', 'add', str(plugin)],
                       cwd=ROOT.parents[1], check=True)
    print('插件已安装。回到仓库根目录运行 pnpm dsh web 启动工作台。')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--ports', type=int, nargs=5, metavar=('MYSQL', 'ACQ', 'MAIL', 'BROWSER', 'CDP'))
    parser.add_argument('--skip-build', action='store_true', help='use plugin artifacts already built by prepare.py')
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--company-admin', action='store_true', help='also install the company administration host')
    mode.add_argument('--server', help='install the company desktop client with this HTTPS server origin')
    args = parser.parse_args()
    if args.server:
        address = urlsplit(args.server)
        if (address.scheme != 'https' or not address.hostname or address.username or address.password
                or address.path not in ('', '/') or address.query or address.fragment):
            parser.error('--server must be an HTTPS origin')
    for command in ('node', 'npm', 'pnpm', 'mysql', 'mysqld'):
        if not shutil.which(command):
            parser.error('Missing executable: ' + command)
    STATE.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (STATE / 'install.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        install(args.ports, args.skip_build, args.company_admin, args.server)
