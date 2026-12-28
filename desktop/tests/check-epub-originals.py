import hashlib, pathlib, sqlite3, sys, tempfile, zipfile
file, expected = sys.argv[1:]
with tempfile.TemporaryDirectory() as tmp:
    db = pathlib.Path(file)
    if db.suffix == ".zip":
        with zipfile.ZipFile(db) as archive:
            db = pathlib.Path(tmp) / "snapshot.db"
            [entry] = [name for name in archive.namelist() if name in ("data/ismism.db", "profile/data/ismism.db")]
            db.write_bytes(archive.read(entry))
    conn = sqlite3.connect(db.resolve().as_uri() + "?mode=ro", uri=True)
    try:
        rows = []
        if conn.execute("SELECT 1 FROM sqlite_master WHERE name='epub_originals'").fetchone():
            rows = [(book, hashlib.sha256(data).hexdigest()) for book, data in conn.execute("SELECT book, content FROM epub_originals")]
        books = conn.execute("SELECT id FROM books WHERE meta LIKE '%EPUB 3 %'").fetchall()
        if len(books) != 1 or rows != ([(books[0][0], expected)] if expected else []):
            raise ValueError("EPUB original count, owner or SHA-256 mismatch")
    finally:
        conn.close()
