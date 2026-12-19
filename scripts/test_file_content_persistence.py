"""Focused smoke test for file-content database persistence.

Run from the project root:
    python scripts/test_file_content_persistence.py
"""
from contextlib import closing
import tempfile
from pathlib import Path

from app.database.database import Database


def main() -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        db_path = Path(temp_dir) / "content_test.db"
        db = Database(str(db_path))
        db.initialize()

        scan_id = db.create_scan("content-test-directory")

        # Explicitly close each connection. sqlite3's connection context manager
        # commits/rolls back transactions but does not itself close the connection.
        with closing(db.get_connection()) as connection:
            cursor = connection.execute(
                """
                INSERT INTO files (
                    scan_id, file_path, file_name, extension, category,
                    size_bytes, created_at, modified_at, accessed_at, mime_type
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    scan_id, r"C:\test\sample.txt", "sample.txt", ".txt",
                    None, 12, None, None, None, "text/plain",
                ),
            )
            file_id = cursor.lastrowid
            connection.commit()

        db.save_file_content(
            file_id=file_id,
            file_type="txt",
            extracted_text="Digital Junk AI content test",
            character_count=29,
            word_count=5,
            extraction_method="text",
            extraction_status="success",
        )

        saved = db.get_file_content(file_id)
        assert saved is not None, "Saved content could not be retrieved."
        assert saved["extracted_text"] == "Digital Junk AI content test"
        assert saved["character_count"] == 29
        assert saved["word_count"] == 5
        assert saved["extraction_status"] == "success"

        # Upsert should update the existing row rather than create a duplicate.
        db.save_file_content(
            file_id=file_id,
            file_type="txt",
            extracted_text="Updated text",
            character_count=12,
            word_count=2,
            extraction_method="text",
            extraction_status="success",
        )
        updated = db.get_file_content(file_id)
        assert updated is not None
        assert updated["extracted_text"] == "Updated text"

        with closing(db.get_connection()) as connection:
            count = connection.execute(
                "SELECT COUNT(*) FROM file_contents WHERE file_id = ?",
                (file_id,),
            ).fetchone()[0]
            assert count == 1, "Upsert created duplicate content rows."

        print("PASS: file-content persistence, retrieval, and upsert.")


if __name__ == "__main__":
    main()
 