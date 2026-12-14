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


def materialize_runtime(plugin, archive, archive_digest):
    """Apply patches to pristine sources and preserve replaced runtime directories."""
    runtime = plugin / 'runtime'
    marker = runtime / '.source-version'
    patches = [path for path in (ROOT / 'setup' / 'managed-mysql.patch', plugin / 'runtime.patch',
                                 plugin / 'admin' / 'runtime.patch') if path.is_file()]
    digest = hashlib.sha256(archive_digest)
    for patch in patches:
        digest.update(hashlib.sha256(patch.read_bytes()).digest())
    # Mail's frontend build patches the extracted sources in place. Re-extract
    # when a patch disappears so upgrades match clean installations.
    if plugin.name == 'dsh-mail-center':
        for patch in sorted(plugin.glob('*.patch')):
            digest.update(hashlib.sha256(patch.read_bytes()).digest())
    version = digest.hexdigest()
    if marker.is_file() and marker.read_text() == version:
        return runtime

    with tempfile.TemporaryDirectory(prefix='.runtime-staging-', dir=plugin) as temp:
        staging = Path(temp) / 'runtime'
        with tarfile.open(archive, 'r:gz') as tar:
            for member in tar:
                prefix, _, relative = member.name.partition('/')
                if prefix not in ('common', plugin.name):
                    continue
                path = Path(relative)
                if not member.isfile() or path.is_absolute() or '..' in path.parts:
                    raise ValueError(f'Invalid source path: {member.name}')
                target = staging / path
                target.parent.mkdir(parents=True, exist_ok=True)
                with target.open('xb') as file:
                    shutil.copyfileobj(tar.extractfile(member), file)
        for patch in patches:
            subprocess.run(['patch', '--batch', '--fuzz=0', '-p1', '--forward', '-i', str(patch)],
                           cwd=staging, check=True)
        (staging / marker.name).write_text(version)
        backup = None
        if runtime.exists():
            backup = Path(tempfile.mkdtemp(prefix='.runtime-previous-', dir=plugin)) / 'runtime'
            runtime.rename(backup)
        try:
            staging.rename(runtime)
        except OSError:
            if backup:
                backup.rename(runtime)
            raise
        if backup:
            print(f'Previous plugin runtime saved at {backup}', flush=True)
    return runtime


def prepare():
    os.environ.setdefault('PUPPETEER_SKIP_DOWNLOAD', 'true')
    archive = ROOT / 'runtime-source.tar.gz'
    digest = hashlib.sha256(archive.read_bytes()).digest()
    for name in PLUGINS:
        plugin = ROOT / name
        runtime = materialize_runtime(plugin, archive, digest)
        # Tracked plugin-specific overrides survive runtime regeneration and take
        # precedence over the shared source archive for owned plugin features.
        overrides = plugin / 'backend'
        if overrides.is_dir():
            for source in overrides.rglob('*'):
                if not source.is_file():
                    continue
                relative = source.relative_to(overrides)
                target = runtime / 'backend' / relative
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(source, target)
        npm_executable = shutil.which('npm') or 'npm'
        npm = ['ci', '--include=dev', '--no-audit', '--no-fund', '--prefer-offline']
        if (plugin / 'package-lock.json').exists():
            subprocess.run([npm_executable, '--prefix', str(plugin), *npm], cwd=plugin, check=True)
        subprocess.run([npm_executable, '--prefix', str(runtime), *npm], cwd=runtime, check=True)
        subprocess.run([npm_executable, '--prefix', str(runtime), 'run', 'build', '--workspace', '@goodjob/integration-connector-sdk'], cwd=runtime, check=True)
        if name == 'dsh-acquisition':
            subprocess.run([npm_executable, '--prefix', str(runtime), 'run', 'build', '--workspace', '@goodjob/local-runner'], cwd=runtime, check=True)
        subprocess.run([npm_executable, '--prefix', str(plugin), 'run', 'build'], cwd=plugin, check=True)


if __name__ == '__main__':
    prepare()
