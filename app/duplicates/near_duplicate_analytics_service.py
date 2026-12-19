from app.database.database import Database


class NearDuplicateAnalyticsService:
    def __init__(self, database: Database | None = None):
        self.database = database or Database()

        self.database.initialize()
        self.database.migrate_scan_statistics()
        self.database.migrate_duplicate_tables()
        self.database.migrate_near_duplicate_tables()

    def get_near_duplicate_summary(self):
        return self.database.get_near_duplicate_summary()

    def get_near_duplicate_summary_by_scan(self, scan_id: int):
        return self.database.get_near_duplicate_summary_by_scan(scan_id)

    def get_near_duplicate_groups(self, scan_id: int | None = None):
        return self.database.get_near_duplicate_groups(scan_id=scan_id)

    def get_near_duplicate_group_files(self, near_duplicate_group_id: int):
        return self.database.get_near_duplicate_group_files(
            near_duplicate_group_id
        )

    def get_largest_near_duplicate_groups(
        self,
        limit: int = 10,
        scan_id: int | None = None,
    ):
        return self.database.get_largest_near_duplicate_groups(
            limit=limit,
            scan_id=scan_id,
        )