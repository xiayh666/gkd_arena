"""Build a distributable, complete simulation payload from an existing Linux worktree."""
import pathlib, subprocess, re, gzip, os
D = pathlib.Path(__file__).resolve().parent
os.chdir(D.parents[1])
def dump(*filters):
    return subprocess.check_output(['docker','exec','arena-postgres','pg_dump','-h','127.0.0.1','-p','15432','-U','arena','-w','-d','arena','--no-owner','--no-privileges','--no-comments','--no-security-labels',*filters])
# Only the catalog schema and the migration ledger. No roles, globals or private runtime tree.
sql = (b'BEGIN;\n'+dump('--schema=arena_catalog')+dump('--table=public.arena_schema_migration')+b'COMMIT;\n')
sql = re.sub(rb"/home/[^/]+/", b"/native-host/", sql)
if re.search(rb'(/home/|/\.runtime/|api[_-]?key|password|join[_-]?key|secret|token)', sql, re.I):
    raise SystemExit('Catalog contains a sensitive marker or executable SQL; inspect source schema before distributing')
subprocess.run(['strip','-o',D/'arena-runtime','target/debug/arena-runtime'], check=True)
subprocess.run(['python3','deploy/native/package.py'],check=True)
(D/'catalog.sql.gz').write_bytes(gzip.compress(sql,mtime=0))
