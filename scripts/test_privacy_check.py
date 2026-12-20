import shutil
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path


class PrivacyCheck(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.script = self.root / 'scripts/privacy-check.py'
        self.script.parent.mkdir()
        source = Path(__file__).resolve().parent
        for name in ['privacy-check.py', 'privacy-samples.json']:
            shutil.copy(source / name, self.script.parent)
        shutil.copytree(source.parent / '.githooks', self.root / '.githooks')
        self.git('init', '-q')
        self.git('config', 'user.name', 'Test')
        self.git('config', 'user.email', 'test@users.noreply.github.com')
        self.git('config', 'core.hooksPath', '.githooks')
        self.git('commit', '--allow-empty', '-qm', 'base')
        self.token = 'sk-' + 'X' * 36

    def git(self, *args, check=True):
        return subprocess.run(['git', *args], cwd=self.root, check=check, capture_output=True, text=True)

    def test_index_and_push(self):
        file = self.root / 'notes.txt'
        file.write_text(self.token)
        self.git('add', file.name)
        file.write_text('safe')
        result = self.git('commit', '-qm', 'bad', check=False)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('provider-token', result.stderr)
        self.assertNotIn(self.token, result.stderr)
        self.git('commit', '--no-verify', '-qm', 'local test')
        self.git('commit', '-qam', 'clean')
        head = self.git('rev-parse', 'HEAD').stdout.strip()
        base = self.git('rev-parse', 'HEAD~2').stdout.strip()
        result = subprocess.run([sys.executable, self.script, 'push', 'origin'],
                                input=f'refs/heads/test {head} refs/heads/test {base}\n',
                                text=True, capture_output=True)
        self.assertEqual(result.returncode, 1)
        self.assertIn('provider-token', result.stdout)
        self.assertNotIn(self.token, result.stdout)

    def test_package(self):
        folder = self.root / 'payload'
        folder.mkdir()
        (folder / 'notes').write_bytes(b'SQLite format 3\0')
        with zipfile.ZipFile(folder / 'assets.zip', 'w') as archive:
            archive.writestr('private/.env', self.token)
            archive.writestr('uploads/photo.png', b'file')
        result = subprocess.run([sys.executable, self.script, 'payload', folder], text=True, capture_output=True)
        self.assertEqual(result.returncode, 1)
        for name in ['database', 'private-path', 'provider-token', 'photo.png']:
            self.assertIn(name, result.stdout)
        self.assertNotIn(self.token, result.stdout)


if __name__ == '__main__':
    unittest.main()
