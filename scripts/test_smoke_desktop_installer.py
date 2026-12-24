import errno
import importlib.util
from pathlib import Path, PureWindowsPath
import subprocess
import sys
import urllib.error
import unittest
from unittest.mock import MagicMock, patch

spec = importlib.util.spec_from_file_location('installer_smoke', Path(__file__).with_name('smoke-desktop-installer.py'))
smoke = importlib.util.module_from_spec(spec)
spec.loader.exec_module(smoke)


class WebViewCloseTests(unittest.TestCase):
    def test_timeout_keeps_waiting_until_connection_is_refused(self):
        process = MagicMock(spec=['webview_port', 'pid', 'poll', 'terminate', 'kill', 'wait'])
        process.webview_port = 12345
        opener = MagicMock()
        opener.open.side_effect = [urllib.error.URLError(TimeoutError('slow endpoint')),
                                   urllib.error.URLError(ConnectionRefusedError(errno.ECONNREFUSED, 'closed'))]
        with patch.object(smoke.urllib.request, 'build_opener', return_value=opener), patch.object(smoke.time, 'sleep'):
            smoke.stop(process)
        self.assertEqual(opener.open.call_count, 2)

    def test_only_timeouts_fail_instead_of_crediting_an_old_webview(self):
        process = MagicMock(spec=['webview_port', 'pid', 'poll', 'terminate', 'kill', 'wait'])
        process.webview_port = 12345
        opener = MagicMock()
        opener.open.side_effect = urllib.error.URLError(TimeoutError('still listening'))
        with patch.object(smoke.urllib.request, 'build_opener', return_value=opener), patch.object(smoke.time, 'sleep'), patch.object(smoke.time, 'monotonic', side_effect=[0, 1, 31]):
            with self.assertRaisesRegex(RuntimeError, 'Old WebView remained running'):
                smoke.stop(process)


class WindowsInstallerContractTests(unittest.TestCase):
    def test_windows_nsi_uses_utf8_bom_and_streamlined_direct_install(self):
        nsi_path = Path(__file__).resolve().parent / 'installers/windows.nsi'
        raw = nsi_path.read_bytes()
        self.assertTrue(raw.startswith(b'\xef\xbb\xbf'), 'windows.nsi must start with a UTF-8 BOM')
        text = raw.decode('utf-8-sig')
        self.assertNotIn('MUI_PAGE_WELCOME', text)
        self.assertNotIn('MUI_PAGE_COMPONENTS', text)
        self.assertNotIn('StageDir', text)
        self.assertIn('!define APP_NAME "BeefTV"', text)
        self.assertIn('!define APP_EXE "BeefTV.exe"', text)
        self.assertIn('!define MUI_FINISHPAGE_RUN "$INSTDIR\\${APP_EXE}"', text)
        self.assertIn('CreateShortcut "$DESKTOP\\${APP_NAME}.lnk" "$INSTDIR\\${APP_EXE}"', text)
        self.assertIn('Software\\Classes\\${APP_SCHEME}', text)
        self.assertIn('taskkill.exe', text)
        self.assertIn('reclaim-webview.ps1', text)
        self.assertNotIn("''", text)
        self.assertIn('Windows 无法移动以下程序文件夹', text)
        ps1_path = Path(__file__).resolve().parent / 'installers/reclaim-webview.ps1'
        ps1_text = ps1_path.read_text(encoding='utf-8')
        self.assertIn("Name='msedgewebview2.exe'", ps1_text)
        self.assertNotIn("''", ps1_text)

    def test_packager_compiles_windows_installer_as_utf8_without_warnings(self):
        import os
        import shutil
        import subprocess
        import tempfile
        packager_path = Path(__file__).with_name('package-desktop-installer.py')
        packager_text = packager_path.read_text(encoding='utf-8')
        self.assertIn("'-INPUTCHARSET', 'UTF8'", packager_text)
        if not shutil.which('makensis'):
            return
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            payload = root / 'payload'
            payload.mkdir()
            (payload / 'BeefTV.exe').write_bytes(b'fixture')
            out_dir = root / 'dist'
            result = subprocess.run(
                [sys.executable, str(packager_path), '--platform', 'windows-amd64',
                 '--input', str(payload), '--output-dir', str(out_dir)],
                capture_output=True, text=True, check=True,
            )
            self.assertIn('(UTF8)', result.stdout)
            self.assertNotIn('warning', result.stdout.lower())
            self.assertEqual(len(list(out_dir.glob('BeefTV-*-windows-amd64-setup.exe'))), 1)

    def test_packager_builds_catstv_installer_without_warnings(self):
        import shutil
        import subprocess
        import tempfile
        makensis = shutil.which('makensis') or r'C:\Program Files (x86)\NSIS\makensis.exe'
        if not Path(makensis).is_file():
            return
        packager_path = Path(__file__).with_name('package-desktop-installer.py')
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            payload = root / 'payload'
            payload.mkdir()
            (payload / 'CatsTV.exe').write_bytes(b'fixture')
            out_dir = root / 'dist'
            result = subprocess.run(
                [sys.executable, str(packager_path), '--platform', 'windows-amd64', '--product', 'catstv',
                 '--input', str(payload), '--output-dir', str(out_dir)],
                capture_output=True, text=True, check=True,
            )
            self.assertIn('(UTF8)', result.stdout)
            self.assertNotIn('warning', result.stdout.lower())
            self.assertIn('Command line defined: "APP_NAME=CatsTV"', result.stdout)
            self.assertIn('Command line defined: "APP_EXE=CatsTV.exe"', result.stdout)
            self.assertIn('Command line defined: "APP_EXE_LOWER=catstv.exe"', result.stdout)
            self.assertIn('Command line defined: "APP_CLI_EXE=beeftv.exe"', result.stdout)
            self.assertIn('Command line defined: "APP_SCHEME=catstv"', result.stdout)
            output = out_dir / f'CatsTV-v{Path(__file__).resolve().parents[1].joinpath("VERSION").read_text().strip()[1:]}-windows-amd64-setup.exe'
            self.assertTrue(output.is_file() and output.stat().st_size > 0)


class DesktopProductContractTests(unittest.TestCase):
    def setUp(self):
        self.local = PureWindowsPath(r'C:\Users\ci\AppData\Local')
        self.roaming = PureWindowsPath(r'C:\Users\ci\AppData\Roaming')
        self.profile = PureWindowsPath(r'C:\Users\ci')

    def layout(self, slug):
        return smoke.windows_layout(smoke.product_spec(slug), self.local, self.roaming, self.profile)

    def test_default_product_is_beeftv_and_unknown_products_fail(self):
        self.assertEqual(smoke.product_spec()['slug'], 'beeftv')
        with self.assertRaisesRegex(ValueError, 'Unsupported desktop product'):
            smoke.product_spec('mystery')
        result = subprocess.run(
            [sys.executable, str(Path(__file__).with_name('smoke-desktop-installer.py')), '--product', 'mystery', '--probe-only'],
            capture_output=True, text=True, timeout=60,
        )
        self.assertEqual(result.returncode, 2)
        self.assertIn('invalid choice', result.stderr)

    def test_catstv_windows_layout_never_uses_beeftv_paths(self):
        cats = self.layout('catstv')
        beef = self.layout('beeftv')
        install_dir = self.local / 'Programs' / 'CatsTV'
        self.assertEqual(cats['install_dir'], install_dir)
        self.assertEqual(cats['executable'], install_dir / 'CatsTV.exe')
        self.assertEqual(cats['uninstaller'], install_dir / 'Uninstall.exe')
        self.assertEqual(cats['log_dir'], self.local / 'CatsTV' / 'Installer')
        self.assertEqual(cats['data_dir'], self.roaming / 'CatsTV')
        self.assertEqual(cats['webview_profile'], self.roaming / 'CatsTV.exe')
        self.assertEqual(cats['webview_dir'], self.roaming / 'CatsTV.exe' / 'EBWebView')
        self.assertEqual(cats['cache_sentinel'], self.roaming / 'CatsTV.exe' / 'cache-sentinel')
        self.assertEqual(cats['start_menu_dir'], self.roaming / 'Microsoft' / 'Windows' / 'Start Menu' / 'Programs' / 'CatsTV')
        self.assertEqual(cats['start_menu_shortcut'], cats['start_menu_dir'] / 'CatsTV.lnk')
        self.assertEqual(cats['start_menu_uninstall_shortcut'], cats['start_menu_dir'] / 'Uninstall.lnk')
        self.assertEqual(cats['desktop_shortcut'], self.profile / 'Desktop' / 'CatsTV.lnk')
        self.assertEqual(cats['registry_uninstall_key'], r'Software\Microsoft\Windows\CurrentVersion\Uninstall\CatsTV')
        self.assertEqual(cats['protocol_key'], r'Software\Classes\catstv')
        self.assertEqual(cats['protocol_description'], 'URL:CatsTV skill link')
        self.assertEqual(cats['protocol_open_command'], f'"{install_dir}\\CatsTV.exe" "%1"')
        self.assertEqual(cats['mutex'], r'Local\CatsTV.Installation')
        for key, value in cats.items():
            self.assertNotIn('beef', str(value).lower(), key)
            self.assertNotEqual(value, beef[key], key)
        self.assertIs(smoke.PRODUCTS['catstv'], smoke.product_spec('catstv'))

    def test_beeftv_layout_keeps_upstream_defaults(self):
        beef = self.layout('beeftv')
        install_dir = self.local / 'Programs' / 'BeefTV'
        self.assertEqual(beef['install_dir'], install_dir)
        self.assertEqual(beef['executable'], install_dir / 'BeefTV.exe')
        self.assertEqual(beef['data_dir'], self.roaming / 'BeefTV')
        self.assertEqual(beef['webview_profile'], self.roaming / 'BeefTV.exe')
        self.assertEqual(beef['webview_dir'], self.roaming / 'BeefTV.exe' / 'EBWebView')
        self.assertEqual(beef['registry_uninstall_key'], r'Software\Microsoft\Windows\CurrentVersion\Uninstall\BeefTV')
        self.assertEqual(beef['protocol_key'], r'Software\Classes\beeftv')
        self.assertEqual(beef['mutex'], r'Local\BeefTV.Installation')

    def test_environment_cleanup_removes_all_product_namespaces(self):
        source = {
            'PATH': 'keep',
            'OTHER_CATSTV_SUFFIX': 'keep',
            'CANVAS_DESKTOP_DATA_DIR': r'C:\real\data',
            'BEEFTV_UPDATER_PUBLIC_KEY': 'beef-key',
            'BEEFTV_EXTRA_LDFLAGS': '-X example',
            'CATSTV_UPDATER_PRIVATE_KEY': 'cats-key',
            'CATSTV_UPDATER_FEED_URL': 'https://updates.example/catstv/feed.json',
            'catstv_lowercase_namespace': 'lower',
        }
        self.assertEqual(smoke.sanitized_environment(source), {'PATH': 'keep', 'OTHER_CATSTV_SUFFIX': 'keep'})


@unittest.skipUnless(sys.platform == 'darwin', 'native macOS disk image verification')
class MacDiskImageTests(unittest.TestCase):
    def test_real_packager_creates_verified_hfs_image(self):
        import plistlib
        import shutil
        import subprocess
        import tempfile
        packager_spec = importlib.util.spec_from_file_location(
            'installer_packager', Path(__file__).with_name('package-desktop-installer.py'))
        packager = importlib.util.module_from_spec(packager_spec)
        packager_spec.loader.exec_module(packager)
        with tempfile.TemporaryDirectory(prefix='beeftv-native-dmg-') as directory:
            root = Path(directory)
            payload = root / 'fixture with spaces' / 'BeefTV.app'
            binary = payload / 'Contents/MacOS/BeefTV'
            binary.parent.mkdir(parents=True)
            shutil.copyfile('/usr/bin/true', binary)
            binary.chmod(0o755)
            with (payload / 'Contents/Info.plist').open('wb') as info:
                plistlib.dump({'CFBundleExecutable': 'BeefTV', 'CFBundleIdentifier': 'test.beeftv.dmg',
                               'CFBundlePackageType': 'APPL', 'CFBundleVersion': '1'}, info)
            subprocess.run(['codesign', '--force', '--sign', '-', str(payload)], check=True,
                           capture_output=True, text=True)
            output = root / 'fixture.dmg'
            packager.package('v1.0.0', 'darwin-amd64', payload, output)
            image_info = subprocess.run(['hdiutil', 'imageinfo', str(output)], check=True,
                                        capture_output=True, text=True).stdout
            self.assertIn('Apple_HFS', image_info)
            self.assertNotIn('Apple_APFS', image_info)
            subprocess.run(['hdiutil', 'verify', str(output)], check=True,
                           capture_output=True, text=True)


if __name__ == '__main__':
    unittest.main()
