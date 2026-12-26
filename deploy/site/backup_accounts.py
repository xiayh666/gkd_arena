"""Take a consistent, session-free snapshot of a running Arena account database."""

import argparse
from contextlib import closing
import os
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory


def snapshot(database: Path, target: Path) -> None:
    source = database.resolve(strict=True)
    if target.exists():
        raise FileExistsError(target)
    target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with closing(sqlite3.connect(":memory:")) as image:
        with closing(sqlite3.connect(source.as_uri() + "?mode=ro", uri=True)) as live:
            live.backup(image)
        if image.execute("SELECT COUNT(*) FROM users WHERE owner=1 AND disabled=0").fetchone() != (1,):
            raise ValueError("Expected exactly one active owner")
        # Never persist even an intermediate snapshot of the session table.
        image.execute("PRAGMA secure_delete=ON")
        image.execute("DELETE FROM sessions")
        image.commit()
        image.execute("VACUUM")
        with TemporaryDirectory(dir=target.parent) as tmp:
            copy = Path(tmp) / "accounts.sqlite"
            with closing(sqlite3.connect(copy)) as db:
                image.backup(db)
                db.execute("PRAGMA journal_mode=DELETE")
                if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
                    raise ValueError("Account database failed integrity check")
                if db.execute("PRAGMA foreign_key_check").fetchone():
                    raise ValueError("Account database failed foreign key check")
                if db.execute("SELECT COUNT(*) FROM sessions").fetchone() != (0,):
                    raise ValueError("Session records found")
            copy.chmod(0o600)
            os.link(copy, target)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", type=Path)
    parser.add_argument("--db", type=Path, default=Path("accounts/users.sqlite"))
    args = parser.parse_args()
    os.umask(0o077)
    snapshot(args.db, args.target)
