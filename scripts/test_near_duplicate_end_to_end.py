from pathlib import Path

from app.database.database import Database
from app.duplicates.near_duplicate_detector import NearDuplicateDetector
from app.duplicates.near_duplicate_storage_service import NearDuplicateStorageService


def main():
    print("=" * 60)
    print("DIGITAL JUNK AI - NEAR-DUPLICATE END-TO-END TEST")
    print("=" * 60)

    database = Database()
    database.initialize()

    latest_scan = database.get_latest_scan()

    if latest_scan is None:
        print("\nNo scan found in the database.")
        print("Run a scan from the Streamlit dashboard first.")
        return

    scan_id = latest_scan[0]
    directory_path = latest_scan[1]

    print(f"\nLatest scan ID: {scan_id}")
    print(f"Directory: {directory_path}")

    file_rows = database.get_files_by_scan(scan_id)

    file_paths = []

    for row in file_rows:
        file_path = Path(row[1])

        if file_path.exists() and file_path.is_file():
            file_paths.append(file_path)

    print(f"Files stored for scan: {len(file_rows)}")
    print(f"Existing files available for detection: {len(file_paths)}")

    detector = NearDuplicateDetector(
        similarity_threshold=8
    )

    near_duplicate_groups = detector.find_near_duplicates(
        file_paths
    )

    print(
        f"\nNear-duplicate groups detected: "
        f"{len(near_duplicate_groups)}"
    )

    if near_duplicate_groups:
        for index, (representative_hash, paths) in enumerate(
            near_duplicate_groups.items(),
            start=1,
        ):
            print(f"\nGroup {index}")
            print(f"Representative hash: {representative_hash}")

            for path in paths:
                print(f"  - {path.name}")

    storage_service = NearDuplicateStorageService(
        database=database
    )

    saved_groups = storage_service.save_near_duplicate_groups(
        scan_id=scan_id,
        near_duplicate_groups=near_duplicate_groups,
        similarity_threshold=8,
    )

    print(
        f"\nGroups saved to database: {saved_groups}"
    )

    summary = database.get_near_duplicate_summary_by_scan(
        scan_id
    )

    print("\nDATABASE SUMMARY")
    print(f"Near-duplicate groups: {summary[0]}")
    print(f"Near-duplicate files: {summary[1]}")
    print(
        f"Recoverable storage: "
        f"{summary[2]} bytes"
    )

    stored_groups = database.get_near_duplicate_groups(
        scan_id=scan_id
    )

    print(
        f"\nStored database groups: "
        f"{len(stored_groups)}"
    )

    if stored_groups:
        print("\nEND-TO-END TEST PASSED")
        print(
            "Detection -> Storage -> Analytics "
            "pipeline is working."
        )
    else:
        print(
            "\nEND-TO-END TEST COMPLETED"
        )
        print(
            "No near-duplicate groups were found "
            "in this scan."
        )


if __name__ == "__main__":
    main()
