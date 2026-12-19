
from pathlib import Path

from app.database.database import Database
from app.duplicates.perceptual_hash_detector import (
    PerceptualHashDetector,
)


class NearDuplicateStorageService:

    def __init__(
        self,
        database: Database | None = None,
    ):

        self.database = (
            database
            or Database()
        )

        self.database.initialize()

        self.database.migrate_scan_statistics()

        self.database.migrate_duplicate_tables()

        self.database.migrate_near_duplicate_tables()

        self.perceptual_hash_detector = (
            PerceptualHashDetector()
        )

    # ==================================================
    # SAVE NEAR-DUPLICATE GROUPS
    # ==================================================

    def save_near_duplicate_groups(
        self,
        scan_id: int,
        near_duplicate_groups: dict[str, list[Path]],
        similarity_threshold: int,
    ) -> int:

        if similarity_threshold < 0:
            raise ValueError(
                "Similarity threshold cannot be negative."
            )

        saved_group_count = 0

        for (
            representative_hash,
            file_paths,
        ) in near_duplicate_groups.items():

            if len(file_paths) < 2:
                continue

            # ------------------------------------------
            # Calculate total storage
            # ------------------------------------------

            total_size_bytes = 0

            for file_path in file_paths:

                try:

                    total_size_bytes += (
                        file_path.stat().st_size
                    )

                except (
                    FileNotFoundError,
                    PermissionError,
                    OSError,
                ):
                    continue

            # ------------------------------------------
            # Calculate recoverable storage
            # ------------------------------------------

            duplicate_size_bytes = 0

            for file_path in file_paths[1:]:

                try:

                    duplicate_size_bytes += (
                        file_path.stat().st_size
                    )

                except (
                    FileNotFoundError,
                    PermissionError,
                    OSError,
                ):
                    continue

            # ------------------------------------------
            # Save group
            # ------------------------------------------

            group_id = (
                self.database.save_near_duplicate_group(
                    scan_id=scan_id,
                    representative_hash=representative_hash,
                    file_count=len(file_paths),
                    total_size_bytes=total_size_bytes,
                    duplicate_size_bytes=duplicate_size_bytes,
                    similarity_threshold=similarity_threshold,
                )
            )

            # ------------------------------------------
            # Calculate representative hash
            # ------------------------------------------

            representative_path = file_paths[0]

            representative_phash = (
                self._calculate_perceptual_hash(
                    representative_path
                )
            )

            if representative_phash is None:
                continue

            # ------------------------------------------
            # Save files
            # ------------------------------------------

            files_saved = 0

            for file_path in file_paths:

                file_id = self._find_file_id(
                    scan_id=scan_id,
                    file_path=file_path,
                )

                if file_id is None:
                    continue

                try:

                    file_size_bytes = (
                        file_path.stat().st_size
                    )

                except (
                    FileNotFoundError,
                    PermissionError,
                    OSError,
                ):

                    file_size_bytes = 0

                perceptual_hash = (
                    self._calculate_perceptual_hash(
                        file_path
                    )
                )

                if perceptual_hash is None:
                    continue

                # --------------------------------------
                # Calculate distance from representative
                # --------------------------------------

                similarity_distance = (
                    self._calculate_similarity_distance(
                        representative_phash,
                        perceptual_hash,
                    )
                )

                self.database.save_near_duplicate_file(
                    near_duplicate_group_id=group_id,
                    file_id=file_id,
                    file_path=str(
                        Path(file_path).resolve()
                    ),
                    file_size_bytes=file_size_bytes,
                    perceptual_hash=perceptual_hash,
                    similarity_distance=similarity_distance,
                )

                files_saved += 1

            if files_saved > 0:
                saved_group_count += 1

        return saved_group_count

    # ==================================================
    # FIND FILE ID
    # ==================================================

    def _find_file_id(
        self,
        scan_id: int,
        file_path: Path,
    ) -> int | None:

        normalized_path = str(
            Path(file_path).resolve()
        )

        with self.database.get_connection() as connection:

            cursor = connection.cursor()

            cursor.execute(
                """
                SELECT id, file_path
                FROM files
                WHERE scan_id = ?
                """,
                (scan_id,),
            )

            rows = cursor.fetchall()

        for row in rows:

            stored_path = str(
                Path(row[1]).resolve()
            )

            if stored_path == normalized_path:
                return row[0]

        return None

    # ==================================================
    # CALCULATE PERCEPTUAL HASH
    # ==================================================

    def _calculate_perceptual_hash(
        self,
        file_path: Path,
    ) -> str | None:

        try:

            perceptual_hash = (
                self.perceptual_hash_detector
                .calculate_phash(file_path)
            )

            return str(
                perceptual_hash
            )

        except (
            FileNotFoundError,
            PermissionError,
            OSError,
            ValueError,
        ):

            return None

        except Exception:

            return None

    # ==================================================
    # CALCULATE SIMILARITY DISTANCE
    # ==================================================

    def _calculate_similarity_distance(
        self,
        representative_hash: str,
        file_hash: str,
    ) -> int:

        try:

            import imagehash

            representative = (
                imagehash.hex_to_hash(
                    representative_hash
                )
            )

            current = (
                imagehash.hex_to_hash(
                    file_hash
                )
            )

            return int(
                self.perceptual_hash_detector
                .calculate_distance(
                    representative,
                    current,
                )
            )

        except (
            ValueError,
            TypeError,
        ):

            return 0

        except Exception:

            return 0

