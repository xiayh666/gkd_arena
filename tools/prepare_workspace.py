"""Install missing generated resources from the extracted simulation bundle into a Git checkout."""
import argparse
import gzip
from pathlib import Path
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]


def install(root, bundle):
    pairs = [(bundle/'deploy/portable/catalog.sql.gz', Path('deploy/portable/catalog.sql.gz'))]
    for origin, destination, suffixes in (
        ('assets/robots/assembly27/1.0.6/model', 'assets/robots/assembly27/1.0.6/model', {'.obj'}),
        ('assets/robots/assembly27/1.0.7/model', 'assets/robots/assembly27/1.0.7/model', {'.obj'}),
        ('frontend/dist/assets/robots', 'frontend/public/assets/robots', {'.glb','.json','.bin','.webp'}),
        ('frontend/dist/assets/devices', 'frontend/public/assets/devices', {'.glb'}),
        ('frontend/dist/experiments/obstacles-v2', 'frontend/public/experiments/obstacles-v2', {'.bin'}),
    ):
        for src in (bundle/origin).iterdir():
            if src.suffix in suffixes:
                pairs.append((src,Path(destination)/src.name))
    for name, dest in [('gkd-heavyctrl','.local/heavy-build/gkd-heavyctrl'),
                       ('gkd-roboctrl','.local/controllers/gkd-roboctrl')]:
        src = bundle/'deploy/native'/name
        if src.is_file():
            pairs.append((src, Path(dest)))
    simulation = Path('assets/simulation/infantry/1.0.2')
    for mesh in (bundle/simulation).rglob('*'):
        if mesh.suffix in {'.stl', '.obj'}:
            pairs.append((mesh, mesh.relative_to(bundle)))
    # Only ignored, untracked files may be supplied by the bundle.
    paths = b''.join(bytes(dest)+b'\0' for _,dest in pairs)
    result = subprocess.run(['git','check-ignore','--stdin','-z'], cwd=root,
                            input=paths,stdout=subprocess.PIPE,check=True)
    allowed = set(result.stdout.split(b'\0'))
    count = 0
    for src, dest in pairs:
        target = root/dest
        if bytes(dest) not in allowed or target.exists() or target.is_symlink():
            continue
        if src.resolve()!=src or not src.is_file() or target.resolve()!=target:
            raise ValueError(f'Unexpected link or missing file: {dest}')
        target.parent.mkdir(parents=True,exist_ok=True)
        with src.open('rb') as inp, target.open('xb') as out:
            shutil.copyfileobj(inp,out)
        if dest.parts[0]=='.local':
            target.chmod(0o700)
        count += 1
    for name in ('frontend/public/assets/robots/heavy-1.0.7.glb',
                 'frontend/public/assets/robots/heavy-teaching-1.0.7.glb',
                 'assets/robots/assembly27/1.0.7/model/body-0-display.obj',
                 'deploy/portable/catalog.sql.gz'):
        if not (root/name).is_file():
            raise ValueError(f'Incomplete resource bundle: {name}')
    print(f'Installed {count} missing files. Existing files retained.')


def seed():
    subprocess.run([sys.executable,ROOT/'tools/database/local.py','start'],check=True)
    psql = ['docker','exec','-i','arena-postgres','psql','-X','-w','-U','arena','-d','arena',
            '-h','127.0.0.1','-p','15432','-v','ON_ERROR_STOP=1']
    sql = "SELECT to_regnamespace('arena_catalog') IS NULL AND to_regclass('public.arena_schema_migration') IS NULL"
    if subprocess.check_output(psql+['-Atc',sql]).strip()!=b't':
        raise SystemExit('Arena catalog already exists. No data imported.')
    with gzip.open(ROOT/'deploy/portable/catalog.sql.gz','rb') as stream:
        data=stream.read()
    if not data.startswith(b'BEGIN;') or not data.rstrip().endswith(b'COMMIT;'):
        raise SystemExit('Expected a transactional Arena snapshot')
    subprocess.run(psql,input=data,check=True,stdout=subprocess.DEVNULL)
    print('Arena catalog imported.')


if __name__=='__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('bundle',type=Path,help='Trusted extracted gkd-arena directory')
    parser.add_argument('--seed',action='store_true',help='Initialize an empty local Arena catalog')
    args=parser.parse_args()
    install(ROOT,args.bundle.resolve())
    if args.seed:
        seed()
