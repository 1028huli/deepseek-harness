"""Materialize each plugin's editable runtime sources and build its local package."""
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parents[1]
PLUGINS = ('dsh-mail-center', 'dsh-acquisition')


def prepare():
    os.environ.setdefault('PUPPETEER_SKIP_DOWNLOAD', 'true')
    archive = ROOT / 'runtime-source.tar.gz'
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    for name in PLUGINS:
        plugin = ROOT / name
        runtime = plugin / 'runtime'
        marker = runtime / '.source-version'
        if not runtime.exists():
            with tempfile.TemporaryDirectory(dir=plugin) as temp:
                staging = Path(temp) / 'runtime'
                with tarfile.open(archive, 'r:gz') as tar:
                    for member in tar:
                        prefix, _, relative = member.name.partition('/')
                        if prefix not in ('common', name):
                            continue
                        path = Path(relative)
                        if not member.isfile() or path.is_absolute() or '..' in path.parts:
                            raise ValueError(f'Invalid source path: {member.name}')
                        target = staging / path
                        target.parent.mkdir(parents=True, exist_ok=True)
                        with target.open('xb') as file:
                            shutil.copyfileobj(tar.extractfile(member), file)
                (staging / marker.name).write_text(digest)
                staging.rename(runtime)
        if not marker.is_file() or marker.read_text() != digest:
            raise RuntimeError(f'Back up and move {runtime} before extracting the updated sources.')
        npm = ['ci', '--include=dev', '--no-audit', '--no-fund', '--prefer-offline']
        if (plugin / 'package-lock.json').exists():
            subprocess.run(['npm', '--prefix', str(plugin), *npm], cwd=plugin, check=True)
        subprocess.run(['npm', '--prefix', str(runtime), *npm], cwd=runtime, check=True)
        subprocess.run(['npm', '--prefix', str(runtime), 'run', 'build', '--workspace', '@goodjob/integration-connector-sdk'], cwd=runtime, check=True)
        if name == 'dsh-acquisition':
            subprocess.run(['npm', '--prefix', str(runtime), 'run', 'build', '--workspace', '@goodjob/local-runner'], cwd=runtime, check=True)
        subprocess.run(['npm', '--prefix', str(plugin), 'run', 'build'], cwd=plugin, check=True)


if __name__ == '__main__':
    prepare()
