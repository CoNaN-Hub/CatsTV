#!/usr/bin/env python3
"""Wrap the existing release payload; updater ZIPs remain unchanged."""
import argparse
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import sys
import zipfile

ROOT = Path(__file__).resolve().parents[1]
SUFFIXES = {'darwin-arm64': '.dmg', 'darwin-amd64': '.dmg',
            'windows-amd64': '-setup.exe', 'linux-amd64': '.deb'}

BRIDGE = 'catstv-browser-bridge'
BRIDGE_FILES = (
    'manifest.json', 'icon16.png', 'icon32.png', 'icon48.png', 'icon128.png',
    'creation-tabs.mjs', 'project-sessions.mjs', 'flow-music-page.mjs', 'flow-page.mjs',
    'pages.mjs', 'popup.css', 'popup.html', 'popup.mjs', 'skill-page.mjs', 'worker.mjs',
)


def bridge_path(platform):
    # Windows update helpers replace only known sidecars. Keep the extension
    # inside agent-host on Windows and Linux, and preserve existing Mac bindings.
    return Path('Contents/Resources' if platform.startswith('darwin-') else 'agent-host') / BRIDGE


def bridge_files():
    for name in BRIDGE_FILES:
        source = ROOT / 'tools' / BRIDGE / name
        if source.is_symlink() or not source.is_file() or not source.stat().st_size:
            raise ValueError(f'Invalid browser bridge source: {name}')
        yield name, source


def check_bridge(platform, payload, stage=False):
    target = payload / bridge_path(platform)
    if target.is_symlink() or target.parent.is_symlink():
        raise ValueError('Unexpected browser bridge link')
    if stage:
        target.mkdir(parents=True, exist_ok=True)
    for name, source in bridge_files():
        dest = target / name
        if stage and not dest.is_symlink():
            shutil.copyfile(source, dest)
            dest.chmod(0o644)
        if dest.is_symlink() or not dest.is_file() or dest.read_bytes() != source.read_bytes():
            raise ValueError(f'Missing or stale browser bridge asset: {name}')
    if set(entry.name for entry in target.iterdir()) != set(BRIDGE_FILES):
        raise ValueError('Unexpected browser bridge files')


def check_bridge_archive(platform, archive):
    root = 'CatsTV.app/' if platform.startswith('darwin-') else 'CatsTV-linux/' if platform == 'linux-amd64' else ''
    prefix = root + bridge_path(platform).as_posix() + '/'
    with zipfile.ZipFile(archive) as bundle:
        actual = sorted(f.filename for f in bundle.infolist() if f.filename.startswith(prefix) and not f.is_dir())
        if actual != sorted(prefix + name for name in BRIDGE_FILES):
            raise ValueError('Unexpected browser bridge layout in update archive')
        for name, source in bridge_files():
            if bundle.read(prefix + name) != source.read_bytes():
                raise ValueError(f'Stale browser bridge asset in update archive: {name}')


def installer_name(version, platform):
    return f'CatsTV-{version}-{platform}{SUFFIXES[platform]}'


def package(version, platform, payload, output):
    if not re.fullmatch(r'v\d+\.\d+\.\d+', version):
        raise ValueError('Installers require a stable repository version')
    payload, output = payload.resolve(), output.resolve()
    exe = payload / ('Contents/MacOS/CatsTV' if platform.startswith('darwin-') else 'CatsTV.exe' if platform == 'windows-amd64' else 'CatsTV')
    if not exe.is_file():
        raise ValueError('Release payload executable is missing')
    check_bridge(platform, payload)
    subprocess.run([sys.executable, str(ROOT / "scripts/privacy-check.py"), "payload", str(payload)], check=True)
    output.parent.mkdir(parents=True, exist_ok=True)
    if platform.startswith('darwin-'):
        subprocess.run(['codesign', '--verify', '--deep', '--strict', str(payload)], check=True)
        with tempfile.TemporaryDirectory(prefix='catstv-dmg-') as directory:
            stage = Path(directory) / 'image'
            stage.mkdir()
            subprocess.run(['ditto', str(payload), str(stage / 'CatsTV.app')], check=True)
            (stage / 'Applications').symlink_to('/Applications')
            shutil.copy2(ROOT / 'docs/desktop-install.md', stage / 'Installation.txt')
            subprocess.run(['hdiutil', 'create', '-volname', 'Cat’s TV', '-srcfolder', str(stage),
                            '-fs', 'HFS+', '-nospotlight', '-format', 'UDZO', '-verbose', '-ov', str(output)], check=True)
    elif platform == 'windows-amd64':
        compiler = shutil.which('makensis') or r'C:\Program Files (x86)\NSIS\makensis.exe'
        with tempfile.TemporaryDirectory(prefix='catstv-nsis-') as directory:
            manifest = Path(directory) / 'installed-root-files.txt'
            manifest.write_text(''.join(path.name + '\n' for path in sorted(payload.iterdir()) if path.is_file()), encoding='utf-8')
            subprocess.run([compiler, '-INPUTCHARSET', 'UTF8', f'-DPAYLOAD={payload}', f'-DOUTPUT={output}',
                            f'-DROOTFILES={manifest}', f'-DVERSION={version[1:]}',
                            str(ROOT / 'scripts/installers/windows.nsi')], check=True)
    else:
        with tempfile.TemporaryDirectory(prefix='catstv-deb-') as directory:
            stage = Path(directory)
            bundle = stage / 'opt/catstv/CatsTV-linux'
            shutil.copytree(payload, bundle, symlinks=True)
            (bundle / '.package-managed').write_text('deb\n')
            control = stage / 'DEBIAN'
            control.mkdir()
            (control / 'control').write_text(
                f'Package: catstv\nVersion: {version[1:]}\nArchitecture: amd64\n'
                'Maintainer: BeefTV Contributors <58928515+glanderness@users.noreply.github.com>\n'
                'Homepage: https://github.com/xiongrubing335100-beep/CatsTV\nSection: graphics\nPriority: optional\n'
                'Depends: libgtk-3-0t64, libwebkit2gtk-4.1-0, gstreamer1.0-plugins-good, '
                'gstreamer1.0-plugins-bad, gstreamer1.0-libav, ffmpeg, fonts-noto-cjk, xdg-utils\n'
                'Description: Cat’s TV creative workspace (Ubuntu 24.04)\n')
            applications = stage / 'usr/share/applications'
            applications.mkdir(parents=True)
            (applications / 'catstv.desktop').write_text(
                '[Desktop Entry]\nType=Application\nName=Cat’s TV\n'
                'Exec=/opt/catstv/CatsTV-linux/CatsTV %u\nIcon=catstv\nMimeType=x-scheme-handler/catstv;\n'
                'Terminal=false\nCategories=Graphics;AudioVideo;\nStartupWMClass=CatsTV\n')
            icons = stage / 'usr/share/pixmaps'
            icons.mkdir(parents=True)
            shutil.copy2(ROOT / 'assets/app-icon.png', icons / 'catstv.png')
            bins = stage / 'usr/bin'
            bins.mkdir(parents=True)
            (bins / 'catstv').symlink_to('/opt/catstv/CatsTV-linux/cli/catstv')
            # copytree keeps build modes, including Node and bundled CLI executables.
            for path in stage.rglob('*'):
                if path.is_dir():
                    path.chmod(0o755)
            subprocess.run(['dpkg-deb', '--root-owner-group', '--build', str(stage), str(output)], check=True)
    print(output)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--version', default=(ROOT / 'VERSION').read_text().strip())
    parser.add_argument('--platform', choices=SUFFIXES, required=True)
    parser.add_argument('--input', type=Path)
    action = parser.add_mutually_exclusive_group()
    action.add_argument('--stage-browser-bridge', action='store_true')
    action.add_argument('--check-browser-bridge-archive', type=Path)
    parser.add_argument('--output-dir', type=Path, default=ROOT / 'dist')
    args = parser.parse_args()
    payload = args.input or ROOT / 'backend/cmd/desktop/build/bin'
    if not args.input:
        if args.platform.startswith('darwin-'):
            payload /= 'CatsTV.app'
        elif args.platform == 'linux-amd64':
            payload /= 'CatsTV-linux'
    if args.stage_browser_bridge:
        check_bridge(args.platform, payload, stage=True)
    elif args.check_browser_bridge_archive:
        check_bridge_archive(args.platform, args.check_browser_bridge_archive)
    else:
        package(args.version, args.platform, payload, args.output_dir / installer_name(args.version, args.platform))


if __name__ == '__main__':
    main()
