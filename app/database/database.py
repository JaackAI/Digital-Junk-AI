
import sqlite3
from datetime import datetime
from pathlib import Path

from app.scanner.metadata import FileMetadata


class _ClosingSQLiteConnection(sqlite3.Connection):
    """SQLite connection that also closes when used in a ``with`` block.

    The standard sqlite3 connection context manager commits or rolls back,
    but does not close the connection. Closing here prevents file locks on
    Windows when temporary database files are cleaned up.
    """

    def __exit__(self, exc_type, exc_value, traceback):
        try:
            return super().__exit__(exc_type, exc_value, traceback)
        finally:
            self.close()


class Database:

    def __init__(
        self,
        database_path: str = "data/digital_junk_ai.db",
    ):
        self.database_path = Path(database_path)

        self.database_path.parent.mkdir(
            parents=True,
            exist_ok=True,
        )

    # ==================================================
    # CONNECTION
    # ==================================================

    def get_connection(self):

        connection = sqlite3.connect(
            self.database_path,
            factory=_ClosingSQLiteConnection,
        )
        connection.row_factory = sqlite3.Row

        connection.execute(
            "PRAGMA foreign_keys = ON"
        )

        return connection

    # ==================================================
    # INITIALIZE DATABASE
    # ==================================================

    def initialize(self):

        # --------------------------------------------------
        # CREATE BASE TABLES
        # --------------------------------------------------

        with self.get_connection() as connection:

            cursor = connection.cursor()

            # ----------------------------------------------
            # SCANS TABLE
            # ----------------------------------------------

            cursor.execute(
                """
                CREATE TABLE IF NOT EXISTS scans (

                    id INTEGER PRIMARY KEY AUTOINCREMENT,

                    directory_path TEXT NOT NULL,

                    started_at TEXT NOT NULL,

                    completed_at TEXT,

                    files_found INTEGER NOT NULL DEFAULT 0,

                    files_processed INTEGER NOT NULL DEFAULT 0,

                    files_failed INTEGER NOT NULL DEFAULT 0,

                    total_size_bytes INTEGER NOT NULL DEFAULT 0
                )
                """
            )

            # ----------------------------------------------
            # FILES TABLE
            # ----------------------------------------------

            cursor.execute(
                """
                CREATE TABLE IF NOT EXISTS files (

                    id INTEGER PRIMARY KEY AUTOINCREMENT,

                    scan_id INTEGER NOT NULL,

                    file_path TEXT NOT NULL,

                    file_name TEXT NOT NULL,

                    extension TEXT,

                    category TEXT,

                    size_bytes INTEGER NOT NULL DEFAULT 0,

                    created_at TEXT,

                    modified_at TEXT,

                    accessed_at TEXT,

                    mime_type TEXT,

                    FOREIGN KEY (scan_id)
                        REFERENCES scans(id)
                        ON DELETE CASCADE
                )
                """
            )

            connection.commit()

        # --------------------------------------------------
        # MIGRATIONS
        # --------------------------------------------------

        self.migrate_scan_statistics()

        self.migrate_scan_status()

        self.migrate_file_category()

        self.migrate_duplicate_tables()

        self.migrate_near_duplicate_tables()

        self.migrate_file_contents()

        # --------------------------------------------------
        # INDEXES
        # --------------------------------------------------

        with self.get_connection() as connection:

            cursor = connection.cursor()

            cursor.execute(
                """
                CREATE INDEX IF NOT EXISTS
                idx_files_scan_id
                ON files(scan_id)
                """
            )

            cursor.execute(
                """
                CREATE INDEX IF NOT EXISTS
                idx_files_extension
                ON files(extension)
                """
            )

            cursor.execute(
                """
                CREATE INDEX IF NOT EXISTS
                idx_files_category
                ON files(category)
                """
            )

            connection.commit()

    # ==================================================
    # SCAN STATUS MIGRATION
    # ==================================================

    def migrate_scan_status(self) -> None:
        """
        Add the status column to the scans table
        for databases created with an older schema.
        """

        with self.get_connection() as connection:

            cursor = connection.cursor()

            cursor.execute(
                """
                PRAGMA table_info(scans)
                """
            )

            columns = {
                row[1]
                for row in cursor.fetchall()
            }

            if "status" not in columns:

                cursor.execute(
                    """
                    ALTER TABLE scans
                    ADD COLUMN status
                    TEXT NOT NULL DEFAULT 'completed'
                    """
                )

            connection.commit()

    # ==================================================
    # SCAN STATISTICS MIGRATION
    # ==================================================

    def migrate_scan_statistics(self) -> None:
        """
        Add scan statistics columns to older databases
        if they do not already exist.
        """

        with self.get_connection() as connection:

            cursor = connection.cursor()

            cursor.execute(
                """
                PRAGMA table_info(scans)
                """
            )

            columns = {
                row[1]
                for row in cursor.fetchall()
            }

            required_columns = {
                "files_found": (
                    "INTEGER NOT NULL DEFAULT 0"
                ),
                "files_processed": (
                    "INTEGER NOT NULL DEFAULT 0"
                ),
                "files_failed": (
                    "INTEGER NOT NULL DEFAULT 0"
                ),
                "total_size_bytes": (
                    "INTEGER NOT NULL DEFAULT 0"
                ),
            }

            for (
                column_name,
                column_definition,
            ) in required_columns.items():

                if column_name not in columns:

                    cursor.execute(
                        f"""
                        ALTER TABLE scans
                        ADD COLUMN {column_name}
                        {column_definition}
                        """
                    )

            connection.commit()

    # ==================================================
    # FILE CATEGORY MIGRATION
    # ==================================================

    def migrate_file_category(self) -> None:
        """
        Add the category column to the files table
        for databases created with an older schema.
        """

        with self.get_connection() as connection:

            cursor = connection.cursor()

            cursor.execute(
                """
                PRAGMA table_info(files)
                """
            )

            columns = {
                row[1]
                for row in cursor.fetchall()
            }

            if "category" not in columns:

                cursor.execute(
                    """
                    ALTER TABLE files
                    ADD COLUMN category TEXT
                    """
                )

            connection.commit()

    # ==================================================
    # DUPLICATE TABLE MIGRATION
    # ==================================================

    def migrate_duplicate_tables(self) -> None:
        """
        Create exact duplicate detection tables
        if they do not already exist.
        """

        with self.get_connection() as connection:

            cursor = connection.cursor()

            # ----------------------------------------------
            # DUPLICATE GROUPS
            # ----------------------------------------------

            cursor.execute(
                """
                CREATE TABLE IF NOT EXISTS duplicate_groups (

                    id INTEGER PRIMARY KEY AUTOINCREMENT,

                    scan_id INTEGER NOT NULL,

                    file_hash TEXT NOT NULL,

                    file_count INTEGER NOT NULL,

                    total_size_bytes
                        INTEGER NOT NULL DEFAULT 0,

                    duplicate_size_bytes
                        INTEGER NOT NULL DEFAULT 0,

                    created_at TEXT NOT NULL,

                    FOREIGN KEY (scan_id)
                        REFERENCES scans(id)
                        ON DELETE CASCADE
                )
                """
            )

            # ----------------------------------------------
            # DUPLICATE FILES
            # ----------------------------------------------

            cursor.execute(
                """
                CREATE TABLE IF NOT EXISTS duplicate_files (

                    id INTEGER PRIMARY KEY AUTOINCREMENT,

                    duplicate_group_id INTEGER NOT NULL,

                    file_id INTEGER NOT NULL,

                    file_path TEXT NOT NULL,

                    file_size_bytes
                        INTEGER NOT NULL DEFAULT 0,

                    FOREIGN KEY (duplicate_group_id)
                        REFERENCES duplicate_groups(id)
                        ON DELETE CASCADE,

                    FOREIGN KEY (file_id)
                        REFERENCES files(id)
                        ON DELETE CASCADE
                )
                """
            )

            # ----------------------------------------------
            # INDEXES
            # ----------------------------------------------

            cursor.execute(
                """
                CREATE INDEX IF NOT EXISTS
                idx_duplicate_groups_scan_id
                ON duplicate_groups(scan_id)
                """
            )

            cursor.execute(
                """
                CREATE INDEX IF NOT EXISTS
                idx_duplicate_groups_file_hash
                ON duplicate_groups(file_hash)
                """
            )

            cursor.execute(
                """
                CREATE INDEX IF NOT EXISTS
                idx_duplicate_files_group_id
                ON duplicate_files(
                    duplicate_group_id
                )
                """
            )

            connection.commit()

    # ==================================================
    # NEAR-DUPLICATE TABLE MIGRATION
    # ==================================================

    def migrate_near_duplicate_tables(self) -> None:
        """
        Create and migrate near-duplicate detection
        tables.

        Near duplicates are visually similar images
        detected using perceptual hashing.
        """

        with self.get_connection() as connection:

            cursor = connection.cursor()

            # ----------------------------------------------
            # NEAR-DUPLICATE GROUPS
            # ----------------------------------------------

            cursor.execute(
                """
                CREATE TABLE IF NOT EXISTS
                near_duplicate_groups (

                    id INTEGER PRIMARY KEY AUTOINCREMENT,

                    scan_id INTEGER NOT NULL,

                    representative_hash TEXT NOT NULL,

                    file_count INTEGER NOT NULL,

                    total_size_bytes
                        INTEGER NOT NULL DEFAULT 0,

                    duplicate_size_bytes
                        INTEGER NOT NULL DEFAULT 0,

                    similarity_threshold
                        INTEGER NOT NULL,

                    created_at TEXT NOT NULL,

                    FOREIGN KEY (scan_id)
                        REFERENCES scans(id)
                        ON DELETE CASCADE
                )
                """
            )

            # ----------------------------------------------
            # NEAR-DUPLICATE FILES
            # ----------------------------------------------

            cursor.execute(
                """
                CREATE TABLE IF NOT EXISTS
                near_duplicate_files (

                    id INTEGER PRIMARY KEY AUTOINCREMENT,

                    near_duplicate_group_id
                        INTEGER NOT NULL,

                    file_id INTEGER NOT NULL,

                    file_path TEXT NOT NULL,

                    file_size_bytes
                        INTEGER NOT NULL DEFAULT 0,

                    perceptual_hash TEXT NOT NULL,

                    similarity_distance
                        INTEGER NOT NULL DEFAULT 0,

                    FOREIGN KEY (
                        near_duplicate_group_id
                    )
                        REFERENCES near_duplicate_groups(id)
                        ON DELETE CASCADE,

                    FOREIGN KEY (file_id)
                        REFERENCES files(id)
                        ON DELETE CASCADE
                )
                """
            )

            # ----------------------------------------------
            # MIGRATE EXISTING DATABASE
            # ----------------------------------------------

            cursor.execute(
                """
                PRAGMA table_info(
                    near_duplicate_files
                )
                """
            )

            columns = {
                row[1]
                for row in cursor.fetchall()
            }

            if "similarity_distance" not in columns:

                cursor.execute(
                    """
                    ALTER TABLE near_duplicate_files
                    ADD COLUMN similarity_distance
                    INTEGER NOT NULL DEFAULT 0
                    """
                )

            # ----------------------------------------------
            # INDEXES
            # ----------------------------------------------

            cursor.execute(
                """
                CREATE INDEX IF NOT EXISTS
                idx_near_duplicate_groups_scan_id
                ON near_duplicate_groups(scan_id)
                """
            )

            cursor.execute(
                """
                CREATE INDEX IF NOT EXISTS
                idx_near_duplicate_groups_hash
                ON near_duplicate_groups(
                    representative_hash
                )
                """
            )

            cursor.execute(
                """
                CREATE INDEX IF NOT EXISTS
                idx_near_duplicate_files_group_id
                ON near_duplicate_files(
                    near_duplicate_group_id
                )
                """
            )

            connection.commit()

    # ==================================================
    # CREATE SCAN
    # ==================================================

    def create_scan(
        self,
        directory_path: str,
    ) -> int:

        started_at = datetime.now().isoformat()

        with self.get_connection() as connection:

            cursor = connection.cursor()

            cursor.execute(
                """
                INSERT INTO scans (
                    directory_path,
                    started_at,
                    status
                )
                VALUES (?, ?, ?)
                """,
                (
                    directory_path,
                    started_at,
                    "running",
                ),
            )

            scan_id = cursor.lastrowid

            connection.commit()

        return scan_id

    # ==================================================
    # COMPLETE SCAN
    # ==================================================

    def complete_scan(
        self,
        scan_id: int,
    ):

        completed_at = datetime.now().isoformat()

        with self.get_connection() as connection:

            cursor = connection.cursor()

            cursor.execute(
                """
                UPDATE scans
                SET completed_at = ?,
                    status = ?
                WHERE id = ?
                """,
                (
                    completed_at,
                    "completed",
                    scan_id,
                ),
            )

            connection.commit()

    # ==================================================
    # UPDATE SCAN STATISTICS
    # ==================================================

    def update_scan_statistics(
        self,
        scan_id: int,
        files_found: int,
        files_processed: int,
        files_failed: int,
        total_size_bytes: int,
    ):

        with self.get_connection() as connection:

            cursor = connection.cursor()

            cursor.execute(
                """
                UPDATE scans
                SET files_found = ?,
                    files_processed = ?,
                    files_failed = ?,
                    total_size_bytes = ?
                WHERE id = ?
                """,
                (
                    files_found,
                    files_processed,
                    files_failed,
                    total_size_bytes,
                    scan_id,
                ),
            )

            connection.commit()

    # ==================================================
    # SAVE FILE
    # ==================================================

    def save_file(
        self,
        scan_id: int,
        metadata: FileMetadata,
    ) -> int:

        with self.get_connection() as connection:

            cursor = connection.cursor()

            cursor.execute(
                """
                INSERT INTO files (
                    scan_id,
                    file_path,
                    file_name,
                    extension,
                    category,
                    size_bytes,
                    created_at,
                    modified_at,
                    accessed_at,
                    mime_type
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    scan_id,
                    metadata.file_path,
                    metadata.file_name,
                    metadata.extension,
                    None,
                    metadata.size_bytes,
                    metadata.created_at.isoformat(),
                    metadata.modified_at.isoformat(),
                    metadata.accessed_at.isoformat(),
                    metadata.mime_type,
                ),
            )

            file_id = cursor.lastrowid

            connection.commit()

        return file_id

    # ==================================================
    # SAVE DUPLICATE GROUP
    # ==================================================

    def save_duplicate_group(
        self,
        scan_id: int,
        file_hash: str,
        file_count: int,
        total_size_bytes: int,
        duplicate_size_bytes: int,
    ) -> int:

        created_at = datetime.now().isoformat()

        with self.get_connection() as connection:

            cursor = connection.cursor()

            cursor.execute(
                """
                INSERT INTO duplicate_groups (
                    scan_id,
                    file_hash,
                    file_count,
                    total_size_bytes,
                    duplicate_size_bytes,
                    created_at
                )
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (
                    scan_id,
                    file_hash,
                    file_count,
                    total_size_bytes,
                    duplicate_size_bytes,
                    created_at,
                ),
            )

            group_id = cursor.lastrowid

            connection.commit()

        return group_id

    # ==================================================
    # SAVE DUPLICATE FILE
    # ==================================================

    def save_duplicate_file(
        self,
        duplicate_group_id: int,
        file_id: int,
        file_path: str,
        file_size_bytes: int,
    ) -> int:

        with self.get_connection() as connection:

            cursor = connection.cursor()

            cursor.execute(
                """
                INSERT INTO duplicate_files (
                    duplicate_group_id,
                    file_id,
                    file_path,
                    file_size_bytes
                )
                VALUES (?, ?, ?, ?)
                """,
                (
                    duplicate_group_id,
                    file_id,
                    file_path,
                    file_size_bytes,
                ),
            )

            duplicate_file_id = cursor.lastrowid

            connection.commit()

        return duplicate_file_id

    # ==================================================
    # SAVE NEAR-DUPLICATE GROUP
    # ==================================================

    def save_near_duplicate_group(
        self,
        scan_id: int,
        representative_hash: str,
        file_count: int,
        total_size_bytes: int,
        duplicate_size_bytes: int,
        similarity_threshold: int,
    ) -> int:

        if similarity_threshold < 0:

            raise ValueError(
                "Similarity threshold cannot be negative."
            )

        created_at = datetime.now().isoformat()

        with self.get_connection() as connection:

            cursor = connection.cursor()

            cursor.execute(
                """
                INSERT INTO near_duplicate_groups (
                    scan_id,
                    representative_hash,
                    file_count,
                    total_size_bytes,
                    duplicate_size_bytes,
                    similarity_threshold,
                    created_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    scan_id,
                    representative_hash,
                    file_count,
                    total_size_bytes,
                    duplicate_size_bytes,
                    similarity_threshold,
                    created_at,
                ),
            )

            group_id = cursor.lastrowid

            connection.commit()

        return group_id

    # ==================================================
    # SAVE NEAR-DUPLICATE FILE
    # ==================================================

    def save_near_duplicate_file(
        self,
        near_duplicate_group_id: int,
        file_id: int,
        file_path: str,
        file_size_bytes: int,
        perceptual_hash: str,
        similarity_distance: int = 0,
    ) -> int:

        if similarity_distance < 0:

            raise ValueError(
                "Similarity distance cannot be negative."
            )

        with self.get_connection() as connection:

            cursor = connection.cursor()

            cursor.execute(
                """
                INSERT INTO near_duplicate_files (
                    near_duplicate_group_id,
                    file_id,
                    file_path,
                    file_size_bytes,
                    perceptual_hash,
                    similarity_distance
                )
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (
                    near_duplicate_group_id,
                    file_id,
                    file_path,
                    file_size_bytes,
                    perceptual_hash,
                    similarity_distance,
                ),
            )

            near_duplicate_file_id = cursor.lastrowid

            connection.commit()

        return near_duplicate_file_id

    # ==================================================
    # SCAN HISTORY
    # ==================================================

    def get_scan_history(self):

        with self.get_connection() as connection:

            cursor = connection.cursor()

            cursor.execute(
                """
                SELECT
                    id,
                    directory_path,
                    started_at,
                    completed_at,
                    files_found,
                    files_processed,
                    files_failed,
                    total_size_bytes,
                    status
                FROM scans
                ORDER BY started_at DESC
                """
            )

            rows = cursor.fetchall()

        return rows

    # ==================================================
    # GET SCAN BY ID
    # ==================================================

    def get_scan_by_id(
        self,
        scan_id: int,
    ):

        with self.get_connection() as connection:

            cursor = connection.cursor()

            cursor.execute(
                """
                SELECT
                    id,
                    directory_path,
                    started_at,
                    completed_at,
                    files_found,
                    files_processed,
                    files_failed,
                    total_size_bytes,
                    status
                FROM scans
                WHERE id = ?
                """,
                (scan_id,),
            )

            row = cursor.fetchone()

        return row

    # ==================================================
    # GET LATEST SCAN
    # ==================================================

    def get_latest_scan(self):

        with self.get_connection() as connection:

            cursor = connection.cursor()

            cursor.execute(
                """
                SELECT
                    id,
                    directory_path,
                    started_at,
                    completed_at,
                    files_found,
                    files_processed,
                    files_failed,
                    total_size_bytes,
                    status
                FROM scans
                ORDER BY started_at DESC
                LIMIT 1
                """
            )

            row = cursor.fetchone()

        return row

    # ==================================================
    # GET FILES BY SCAN
    # ==================================================

    def get_files_by_scan(
        self,
        scan_id: int,
    ):

        with self.get_connection() as connection:

            cursor = connection.cursor()

            cursor.execute(
                """
                SELECT
                    id,
                    file_path,
                    file_name,
                    extension,
                    category,
                    size_bytes,
                    created_at,
                    modified_at,
                    accessed_at,
                    mime_type
                FROM files
                WHERE scan_id = ?
                ORDER BY file_path
                """,
                (scan_id,),
            )

            rows = cursor.fetchall()

        return rows

    # ==================================================
    # STORAGE SUMMARY
    # ==================================================

    def get_storage_summary(self):

        with self.get_connection() as connection:

            cursor = connection.cursor()

            cursor.execute(
                """
                SELECT
                    COUNT(*) AS total_files,
                    COALESCE(
                        SUM(size_bytes),
                        0
                    ) AS total_size_bytes
                FROM files
                """
            )

            row = cursor.fetchone()

        return row

    # ==================================================
    # STORAGE BY EXTENSION
    # ==================================================

    def get_storage_by_extension(self):

        with self.get_connection() as connection:

            cursor = connection.cursor()

            cursor.execute(
                """
                SELECT
                    extension,
                    COUNT(*) AS file_count,
                    COALESCE(
                        SUM(size_bytes),
                        0
                    ) AS total_size_bytes
                FROM files
                GROUP BY extension
                ORDER BY total_size_bytes DESC
                """
            )

            rows = cursor.fetchall()

        return rows

    # ==================================================
    # STORAGE BY CATEGORY
    # ==================================================

    def get_storage_by_category(self):

        with self.get_connection() as connection:

            cursor = connection.cursor()

            cursor.execute(
                """
                SELECT
                    category,
                    COUNT(*) AS file_count,
                    COALESCE(
                        SUM(size_bytes),
                        0
                    ) AS total_size_bytes
                FROM files
                GROUP BY category
                ORDER BY total_size_bytes DESC
                """
            )

            rows = cursor.fetchall()

        return rows

    # ==================================================
    # LARGEST FILES
    # ==================================================

    def get_largest_files(
        self,
        limit: int = 10,
    ):

        with self.get_connection() as connection:

            cursor = connection.cursor()

            cursor.execute(
                """
                SELECT
                    id,
                    file_path,
                    file_name,
                    extension,
                    category,
                    size_bytes
                FROM files
                ORDER BY size_bytes DESC
                LIMIT ?
                """,
                (limit,),
            )

            rows = cursor.fetchall()

        return rows

    # ==================================================
    # LATEST SCAN STORAGE SUMMARY
    # ==================================================

    def get_latest_scan_storage_summary(self):

        latest_scan = self.get_latest_scan()

        if latest_scan is None:
            return None

        scan_id = latest_scan[0]

        with self.get_connection() as connection:

            cursor = connection.cursor()

            cursor.execute(
                """
                SELECT
                    COUNT(*),
                    COALESCE(
                        SUM(size_bytes),
                        0
                    )
                FROM files
                WHERE scan_id = ?
                """,
                (scan_id,),
            )

            row = cursor.fetchone()

        return row

    # ==================================================
    # LATEST SCAN STORAGE BY CATEGORY
    # ==================================================

    def get_latest_scan_storage_by_category(self):

        latest_scan = self.get_latest_scan()

        if latest_scan is None:
            return []

        scan_id = latest_scan[0]

        with self.get_connection() as connection:

            cursor = connection.cursor()

            cursor.execute(
                """
                SELECT
                    category,
                    COUNT(*),
                    COALESCE(
                        SUM(size_bytes),
                        0
                    )
                FROM files
                WHERE scan_id = ?
                GROUP BY category
                ORDER BY SUM(size_bytes) DESC
                """,
                (scan_id,),
            )

            rows = cursor.fetchall()

        return rows

    # ==================================================
    # LATEST SCAN LARGEST FILES
    # ==================================================

    def get_latest_scan_largest_files(
        self,
        limit: int = 10,
    ):

        latest_scan = self.get_latest_scan()

        if latest_scan is None:
            return []

        scan_id = latest_scan[0]

        with self.get_connection() as connection:

            cursor = connection.cursor()

            cursor.execute(
                """
                SELECT
                    id,
                    file_path,
                    file_name,
                    extension,
                    category,
                    size_bytes
                FROM files
                WHERE scan_id = ?
                ORDER BY size_bytes DESC
                LIMIT ?
                """,
                (
                    scan_id,
                    limit,
                ),
            )

            rows = cursor.fetchall()

        return rows

    # ==================================================
    # DUPLICATE GROUPS
    # ==================================================

    def get_duplicate_groups(
        self,
        scan_id: int | None = None,
    ):

        with self.get_connection() as connection:

            cursor = connection.cursor()

            if scan_id is None:

                cursor.execute(
                    """
                    SELECT
                        id,
                        scan_id,
                        file_hash,
                        file_count,
                        total_size_bytes,
                        duplicate_size_bytes,
                        created_at
                    FROM duplicate_groups
                    ORDER BY duplicate_size_bytes DESC
                    """
                )

            else:

                cursor.execute(
                    """
                    SELECT
                        id,
                        scan_id,
                        file_hash,
                        file_count,
                        total_size_bytes,
                        duplicate_size_bytes,
                        created_at
                    FROM duplicate_groups
                    WHERE scan_id = ?
                    ORDER BY duplicate_size_bytes DESC
                    """,
                    (scan_id,),
                )

            rows = cursor.fetchall()

        return rows

    # ==================================================
    # DUPLICATE GROUP FILES
    # ==================================================

    def get_duplicate_group_files(
        self,
        duplicate_group_id: int,
    ):

        with self.get_connection() as connection:

            cursor = connection.cursor()

            cursor.execute(
                """
                SELECT
                    id,
                    duplicate_group_id,
                    file_id,
                    file_path,
                    file_size_bytes
                FROM duplicate_files
                WHERE duplicate_group_id = ?
                ORDER BY file_path
                """,
                (duplicate_group_id,),
            )

            rows = cursor.fetchall()

        return rows

    # ==================================================
    # NEAR-DUPLICATE GROUPS
    # ==================================================

    def get_near_duplicate_groups(
        self,
        scan_id: int | None = None,
    ):

        with self.get_connection() as connection:

            cursor = connection.cursor()

            if scan_id is None:

                cursor.execute(
                    """
                    SELECT
                        id,
                        scan_id,
                        representative_hash,
                        file_count,
                        total_size_bytes,
                        duplicate_size_bytes,
                        similarity_threshold,
                        created_at
                    FROM near_duplicate_groups
                    ORDER BY duplicate_size_bytes DESC
                    """
                )

            else:

                cursor.execute(
                    """
                    SELECT
                        id,
                        scan_id,
                        representative_hash,
                        file_count,
                        total_size_bytes,
                        duplicate_size_bytes,
                        similarity_threshold,
                        created_at
                    FROM near_duplicate_groups
                    WHERE scan_id = ?
                    ORDER BY duplicate_size_bytes DESC
                    """,
                    (scan_id,),
                )

            rows = cursor.fetchall()

        return rows

    # ==================================================
    # NEAR-DUPLICATE GROUP FILES
    # ==================================================

    def get_near_duplicate_group_files(
        self,
        near_duplicate_group_id: int,
    ):

        with self.get_connection() as connection:

            cursor = connection.cursor()

            cursor.execute(
                """
                SELECT
                    id,
                    near_duplicate_group_id,
                    file_id,
                    file_path,
                    file_size_bytes,
                    perceptual_hash,
                    similarity_distance
                FROM near_duplicate_files
                WHERE near_duplicate_group_id = ?
                ORDER BY similarity_distance ASC
                """,
                (near_duplicate_group_id,),
            )

            rows = cursor.fetchall()

        return rows

    # ==================================================
    # DUPLICATE SUMMARY
    # ==================================================

    def get_duplicate_summary(self):

        with self.get_connection() as connection:

            cursor = connection.cursor()

            cursor.execute(
                """
                SELECT
                    COUNT(DISTINCT id),
                    COALESCE(
                        SUM(file_count),
                        0
                    ),
                    COALESCE(
                        SUM(duplicate_size_bytes),
                        0
                    )
                FROM duplicate_groups
                """
            )

            row = cursor.fetchone()

        return row

    # ==================================================
    # NEAR-DUPLICATE SUMMARY
    # ==================================================

    def get_near_duplicate_summary(self):

        with self.get_connection() as connection:

            cursor = connection.cursor()

            cursor.execute(
                """
                SELECT
                    COUNT(DISTINCT id),
                    COALESCE(
                        SUM(file_count),
                        0
                    ),
                    COALESCE(
                        SUM(duplicate_size_bytes),
                        0
                    )
                FROM near_duplicate_groups
                """
            )

            row = cursor.fetchone()

        return row

    def get_near_duplicate_summary_by_scan(self, scan_id: int):

        with self.get_connection() as connection:

            cursor = connection.cursor()

            cursor.execute(
                """
                SELECT
                    COUNT(DISTINCT id),
                    COALESCE(
                        SUM(file_count),
                        0
                    ),
                    COALESCE(
                        SUM(duplicate_size_bytes),
                        0
                    )
                FROM near_duplicate_groups
                WHERE scan_id = ?
                """,
                (scan_id,),
            )

            row = cursor.fetchone()

        return row

    # ==================================================
    # LARGEST DUPLICATE GROUPS
    # ==================================================

    def get_largest_duplicate_groups(
        self,
        limit: int = 10,
        scan_id: int | None = None,
    ):

        with self.get_connection() as connection:

            cursor = connection.cursor()

            if scan_id is None:

                cursor.execute(
                    """
                    SELECT
                        id,
                        scan_id,
                        file_hash,
                        file_count,
                        total_size_bytes,
                        duplicate_size_bytes
                    FROM duplicate_groups
                    ORDER BY duplicate_size_bytes DESC
                    LIMIT ?
                    """,
                    (limit,),
                )

            else:

                cursor.execute(
                    """
                    SELECT
                        id,
                        scan_id,
                        file_hash,
                        file_count,
                        total_size_bytes,
                        duplicate_size_bytes
                    FROM duplicate_groups
                    WHERE scan_id = ?
                    ORDER BY duplicate_size_bytes DESC
                    LIMIT ?
                    """,
                    (
                        scan_id,
                        limit,
                    ),
                )

            rows = cursor.fetchall()

        return rows

    # ==================================================
    # LARGEST NEAR-DUPLICATE GROUPS
    # ==================================================

    def get_largest_near_duplicate_groups(
        self,
        limit: int = 10,
        scan_id: int | None = None,
    ):

        with self.get_connection() as connection:

            cursor = connection.cursor()

            if scan_id is None:

                cursor.execute(
                    """
                    SELECT
                        id,
                        scan_id,
                        representative_hash,
                        file_count,
                        total_size_bytes,
                        duplicate_size_bytes,
                        similarity_threshold
                    FROM near_duplicate_groups
                    ORDER BY duplicate_size_bytes DESC
                    LIMIT ?
                    """,
                    (limit,),
                )

            else:

                cursor.execute(
                    """
                    SELECT
                        id,
                        scan_id,
                        representative_hash,
                        file_count,
                        total_size_bytes,
                        duplicate_size_bytes,
                        similarity_threshold
                    FROM near_duplicate_groups
                    WHERE scan_id = ?
                    ORDER BY duplicate_size_bytes DESC
                    LIMIT ?
                    """,
                    (
                        scan_id,
                        limit,
                    ),
                )

            rows = cursor.fetchall()

        return rows

    # ==================================================
    # FILE CONTENTS MIGRATION
    # ==================================================

    def migrate_file_contents(self) -> None:
        """Create storage for extracted file content."""

        with self.get_connection() as connection:
            connection.execute(
                """
                CREATE TABLE IF NOT EXISTS file_contents (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    file_id INTEGER NOT NULL UNIQUE,
                    file_type TEXT NOT NULL,
                    extracted_text TEXT NOT NULL DEFAULT '',
                    character_count INTEGER NOT NULL DEFAULT 0,
                    word_count INTEGER NOT NULL DEFAULT 0,
                    extraction_method TEXT NOT NULL,
                    extraction_status TEXT NOT NULL,
                    error_message TEXT,
                    extracted_at TEXT NOT NULL,
                    FOREIGN KEY (file_id)
                        REFERENCES files(id)
                        ON DELETE CASCADE
                )
                """
            )

            connection.execute(
                """
                CREATE INDEX IF NOT EXISTS
                idx_file_contents_status
                ON file_contents(extraction_status)
                """
            )

            connection.commit()

    # ==================================================
    # FILE CONTENT PERSISTENCE
    # ==================================================

    def save_file_content(
        self,
        file_id: int,
        file_type: str,
        extracted_text: str,
        character_count: int,
        word_count: int,
        extraction_method: str,
        extraction_status: str,
        error_message: str | None = None,
    ) -> None:
        """Insert or update extracted content for a file."""

        extracted_at = datetime.now().isoformat()

        with self.get_connection() as connection:
            connection.execute(
                """
                INSERT INTO file_contents (
                    file_id,
                    file_type,
                    extracted_text,
                    character_count,
                    word_count,
                    extraction_method,
                    extraction_status,
                    error_message,
                    extracted_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(file_id) DO UPDATE SET
                    file_type = excluded.file_type,
                    extracted_text = excluded.extracted_text,
                    character_count = excluded.character_count,
                    word_count = excluded.word_count,
                    extraction_method = excluded.extraction_method,
                    extraction_status = excluded.extraction_status,
                    error_message = excluded.error_message,
                    extracted_at = excluded.extracted_at
                """,
                (
                    file_id,
                    file_type,
                    extracted_text,
                    character_count,
                    word_count,
                    extraction_method,
                    extraction_status,
                    error_message,
                    extracted_at,
                ),
            )
            connection.commit()

    def get_file_content(
        self,
        file_id: int,
    ) -> dict | None:
        """Retrieve extracted content for a file."""

        with self.get_connection() as connection:
            connection.row_factory = sqlite3.Row
            row = connection.execute(
                """
                SELECT
                    id,
                    file_id,
                    file_type,
                    extracted_text,
                    character_count,
                    word_count,
                    extraction_method,
                    extraction_status,
                    error_message,
                    extracted_at
                FROM file_contents
                WHERE file_id = ?
                """,
                (file_id,),
            ).fetchone()

        return dict(row) if row else None

