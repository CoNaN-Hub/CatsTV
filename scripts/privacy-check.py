#!/usr/bin/env python3
"""Local-only privacy gate. Never print matched content or commit messages."""
import collections
import hashlib
import io
import json
import re
import subprocess
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
counts = collections.Counter()
issues = set()
# Excalidraw public Firebase client identifier, matched by exact digest.
PUBLIC = {"831eae7f580f7721f62d7f654e8c071879bcafd6452d5613f8db051f15082b85"}
# Go's runtime.gcdata pointer bitmap contains an incidental run of ASCII digits.
# Match the entire reviewed window (32 bytes on each side), never the digits alone.
MACHO_GC_WINDOW = "57605d0a215533735f4a9590ed6101a4207fdc9460259136382d3c528a761647"
patterns = {
    "provider-token": rb'(?<![\w-])(?:sk-[\w-]{24,}|gh[pousr]_[\w]{30,}|github_pat_[\w]{40,}|glpat-[\w-]{20,}|xox[baprs]-[\w-]{20,}|(?:AKIA|ASIA)[A-Z0-9]{16}|AIza[\w-]{35}|eyJ[\w-]{14,}\.eyJ[\w-]{14,}\.[\w-]{16,})',
    "private-key": rb'-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[\s\S]{48,16384}?-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----',
    "literal": rb'''(?i)\b(?:[a-z0-9_]{1,48}[_-])?(?:api[_-]?key|access[_-]?(?:token|key)|refresh[_-]?token|client[_-]?secret|secret[_-]?key|password|token|authorization)["']?\s*[:=]\s*["'](?:bearer )?([a-z0-9_+./=~-]{16,})''',
    "environment": rb'(?im)^\s*[A-Z0-9_]*(?:API_KEY|ACCESS_TOKEN|SECRET_KEY|PASSWORD|AUTH_TOKEN)\s*=\s*([\w+./=~-]{12,})',
    "local-path": rb'(?:/Users/|[A-Za-z]:[\\/]+Users[\\/]+)[a-zA-Z0-9._-]+(?:[\\/]|\b)',
    "personal-email": rb'(?i)\b[a-z0-9._+-]{1,64}@(?:qq\.com|163\.com|icloud\.com|gmail\.com|outlook\.com|hotmail\.com|[^\s<>@]+\.local)\b',
    "phone": rb'(?<![\w.])1[3-9][0-9]{9}(?!\w)',
}
rules = {k: re.compile(v) for k,v in patterns.items()}
forbidden = re.compile(r'(?i)(?:^|/)(?:\.env(?:\.(?!example$|sample$|template$).*)?|\.netrc|\.npmrc|\.git-credentials|id_rsa|id_ed25519|auth\.json|credentials\.json|.*\.(?:db|sqlite3?|db-wal|db-shm|log|p12|pfx|key|pem|mobileprovision)|(?:catstv-data|beeftv-data|private-media|camera-roll|personal|downloads|\.codex|\.ssh|\.aws|uploads|private-assets|user-data|browser-profile)/.*)$')

def git(*args):
    return subprocess.check_output(['git', *args], cwd=ROOT)

def report(kind, path, oid=''):
    issues.add((kind, path, oid[:10]))

def scope(path):
    if 'node_modules/' in path or path.endswith(('/bin/node','/MacOS/CatsTV')):
        return 'dependency'
    if path in ('SECURITY.md','web/previs/TrumanMap/public/notices.txt'):
        return 'notice'
    if 'web/previs/TrumanMap/src/master' in path:
        return 'citation'
    if re.search(r'(?:_test\.go|\.test\.|/test/|/testdata/|/test-support/|model-proxy-cases\.mjs)',path):
        return 'fixture'
    return 'application'

reviewed = json.loads(Path(__file__).with_name('privacy-samples.json').read_text())
def known(path, kind, value):
    digest = hashlib.sha256(value).hexdigest()
    if kind in ('provider-token','literal') and digest in PUBLIC:
        return True
    return digest in reviewed.get(scope(path), {}).get(kind, ())

def inspect(path, data, oid='', depth=0):
    counts['files'] += 1
    if data.startswith(b'SQLite format 3\0'):
        report('database', path, oid)
    lower = data.lower()
    for name, rule in rules.items():
        if name == 'personal-email' and 'node_modules/' in path and path.endswith(('package.json','LICENSE','LICENSE.md','README.md','CHANGELOG.md')):
            continue
        if name == 'personal-email' and not any(s in lower for s in (b'@qq.',b'@163.',b'@icloud.',b'@gmail.',b'@outlook.',b'@hotmail.',b'.local')):
            continue
        if name in ('literal','environment') and not any(s in lower for s in (b'key',b'token',b'password',b'secret',b'authorization')):
            continue
        if name == 'local-path' and b'Users' not in data:
            continue
        if name == 'provider-token' and not any(prefix in data for prefix in (b'sk-', b'gh', b'glpat-', b'xox', b'AKIA', b'ASIA', b'AIza', b'eyJ')):
            continue
        if name == 'phone' and b'1' not in data:
            continue
        for match in rule.finditer(data):
            if (name == 'phone' and path == 'Contents/MacOS/CatsTV'
                    and data.startswith(b'\xcf\xfa\xed\xfe')
                    and hashlib.sha256(data[match.start()-32:match.end()+32]).hexdigest() == MACHO_GC_WINDOW):
                continue
            value = match.groups()[0] if match.groups() else match[0]
            if known(path,name,value):
                continue
            report(name, path, oid)
            break
    if data.startswith(b'PK\x03\x04') and zipfile.is_zipfile(io.BytesIO(data)):
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            for item in archive.infolist():
                if item.is_dir():
                    continue
                child = path + '!/' + item.filename
                check_path(child, oid)
                if depth >= 4 or item.file_size > 128 * 1024**2:
                    report('archive-limit', path, oid)
                    return
                inspect(child, archive.read(item), oid, depth+1)

def check_path(path, oid=''):
    if re.search(r'node_modules/openai/(?:src/)?resources/uploads/(?:index|parts|uploads)\.(?:d\.)?[cm]?[jt]s(?:\.map)?$',path):
        return
    data_path = 'node_modules/' not in path and 'data' in path.lower().split('/')[:-1]
    if data_path or forbidden.search(path) or re.search(r'(?i)(?:^|/)(?:IMG_\d+|DSC_?\d+|codex-clipboard-.*|Screenshot .*|截屏.*)\.(?:heic|jpe?g|png|mov|mp4)$',path):
        report('private-path', path, oid)

def objects(entries):
    with subprocess.Popen(['git','cat-file','--batch'], cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as p:
        for oid,path in entries.items():
            p.stdin.write(oid.encode()+b'\n')
            p.stdin.flush()
            key,kind,size = p.stdout.readline().split()
            data = p.stdout.read(int(size))
            if p.stdout.read(1) != b'\n' or key.decode()!=oid:
                raise ValueError('incomplete object')
            counts[kind.decode()] += 1
            if kind == b'blob':
                inspect(path, data, oid)
            elif kind in (b'commit',b'tag'):
                header,_,message = data.partition(b'\n\n')
                inspect(kind.decode(),message,oid)
                if re.search(rb'@[^>\n]+\.local>', header):
                    report('local-author',kind.decode(),oid)
                elif re.search(rb'<[^>\n]+@(?!users\.noreply\.github\.com>|github\.com>)[^>\n]+>',header):
                    counts['other-email-metadata'] += 1
        p.stdin.close()
        if p.wait():
            raise ValueError('git read failed')

def history(revs):
    if git('rev-parse','--is-shallow-repository').strip()!=b'false':
        raise ValueError('shallow history')
    entries = {}
    for line in git('rev-list','--objects',*revs).splitlines():
        oid,_,path = line.decode(errors='replace').partition(' ')
        entries[oid] = path
    for path in set(git('log','--format=','--name-only','--no-renames','-m','-z',*revs).split(b'\0')):
        check_path(path.decode(errors='replace'))
    objects(entries)

def main():
    mode,*args = sys.argv[1:]
    if mode == 'staged':
        for ident in ('GIT_AUTHOR_IDENT','GIT_COMMITTER_IDENT'):
            if b'.local>' in git('var',ident):
                report('local-author',ident)
        entries = {}
        raw = git('diff','--cached','--no-renames','--raw','--no-abbrev','--diff-filter=AMT','-z').split(b'\0')
        for header,path in zip(raw[::2],raw[1::2]):
            name = path.decode(errors='replace')
            check_path(name)
            entries[header.split()[3].decode()] = name
        objects(entries)
    elif mode == 'push':
        for line in sys.stdin:
            _,new,_,old = line.split()
            if new.strip('0'):
                history([new, '^'+old] if old.strip('0') else [new,'--not','--remotes='+args[0]])
    elif mode == 'history':
        history(args or ['--all'])
    elif mode == 'source':
        for base in (ROOT, ROOT / 'web'):
            for env in base.glob('.env*'):
                check_path(env.name)
        for raw in git('ls-files','-z','--cached','--others','--exclude-standard').split(b'\0'):
            if not raw:
                continue
            name = raw.decode()
            path = ROOT / name
            check_path(name)
            if path.is_symlink():
                path.resolve(strict=True).relative_to(ROOT)
            if path.is_file():
                inspect(name,path.read_bytes())
    elif mode == 'payload':
        root = Path(args[0]).resolve(strict=True)
        if not root.is_dir():
            raise ValueError('invalid payload')
        for file in root.rglob('*'):
            name = file.relative_to(root).as_posix()
            if file.is_symlink():
                file.resolve(strict=True).relative_to(root)
            if file.is_file():
                if name.endswith('/npm/.npmrc') and not file.stat().st_size:
                    continue
                check_path(name)
                inspect(name,file.read_bytes())
    else:
        raise ValueError('unknown mode')
    print('Privacy check:',dict(counts),'findings:',len(issues))
    print(dict(collections.Counter(kind for kind,_,_ in issues)))
    for kind,path,oid in sorted(issues):
        print(kind,repr(path),oid)
    return int(bool(issues))

if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception as exc:
        sys.exit('Privacy check incomplete: '+type(exc).__name__)
