from pathlib import Path

from app.duplicates.perceptual_hash_detector import PerceptualHashDetector


class NearDuplicateDetector:
    def __init__(
        self,
        perceptual_hash_detector=None,
        similarity_threshold: int = 8,
    ):
        if similarity_threshold < 0:
            raise ValueError(
                "Similarity threshold cannot be negative."
            )

        self.perceptual_hash_detector = (
            perceptual_hash_detector
            or PerceptualHashDetector()
        )

        self.similarity_threshold = similarity_threshold

    def find_near_duplicates(
        self,
        file_paths: list[Path],
    ) -> dict[str, list[Path]]:

        image_hashes = {}

        # -------------------------------------------------
        # Step 1: Calculate perceptual hashes
        # -------------------------------------------------

        for file_path in file_paths:

            path = Path(file_path)

            if (
                path.suffix.lower()
                not in self.perceptual_hash_detector.SUPPORTED_EXTENSIONS
            ):
                continue

            try:

                image_hash = (
                    self.perceptual_hash_detector.calculate_phash(
                        path
                    )
                )

                image_hashes[path] = image_hash

            except (
                FileNotFoundError,
                PermissionError,
                OSError,
                ValueError,
            ):
                continue

            except Exception:
                continue

        paths = list(image_hashes.keys())

        if len(paths) < 2:
            return {}

        # -------------------------------------------------
        # Step 2: Build similarity graph
        # -------------------------------------------------

        graph = {
            path: set()
            for path in paths
        }

        for index, first_path in enumerate(paths):

            first_hash = image_hashes[first_path]

            for second_path in paths[index + 1:]:

                second_hash = image_hashes[second_path]

                distance = (
                    self.perceptual_hash_detector.calculate_distance(
                        first_hash,
                        second_hash,
                    )
                )

                if distance <= self.similarity_threshold:

                    graph[first_path].add(second_path)
                    graph[second_path].add(first_path)

        # -------------------------------------------------
        # Step 3: Find connected components
        # -------------------------------------------------

        visited = set()
        groups = []

        for path in paths:

            if path in visited:
                continue

            stack = [path]
            component = []

            while stack:

                current_path = stack.pop()

                if current_path in visited:
                    continue

                visited.add(current_path)
                component.append(current_path)

                for neighbor in graph[current_path]:

                    if neighbor not in visited:
                        stack.append(neighbor)

            if len(component) > 1:
                groups.append(component)

        # -------------------------------------------------
        # Step 4: Build result dictionary
        # -------------------------------------------------

        result = {}

        for group in groups:

            representative_path = group[0]

            representative_hash = str(
                image_hashes[representative_path]
            )

            result[representative_hash] = group

        return result

    def get_near_duplicate_file_count(
        self,
        near_duplicate_groups,
    ) -> int:

        return sum(
            len(paths)
            for paths in near_duplicate_groups.values()
        )

    def get_near_duplicate_group_count(
        self,
        near_duplicate_groups,
    ) -> int:

        return len(near_duplicate_groups)

    def get_near_duplicate_storage_bytes(
        self,
        near_duplicate_groups,
    ) -> int:

        duplicate_storage = 0

        for paths in near_duplicate_groups.values():

            for file_path in paths[1:]:

                try:

                    duplicate_storage += (
                        file_path.stat().st_size
                    )

                except (
                    FileNotFoundError,
                    PermissionError,
                    OSError,
                ):
                    continue

        return duplicate_storage