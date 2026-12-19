from pathlib import Path
import tempfile

from PIL import Image, ImageDraw

from app.duplicates.near_duplicate_detector import NearDuplicateDetector


def create_test_image(path: Path, variation: int) -> None:
    image = Image.new(
        "RGB",
        (200, 200),
        "white",
    )

    draw = ImageDraw.Draw(image)

    # Create slightly different versions
    draw.rectangle(
        (
            50 + variation,
            50,
            150 + variation,
            150,
        ),
        fill="black",
    )

    image.save(path)


def main():

    print("=" * 60)
    print("NEAR-DUPLICATE GROUPING TEST")
    print("=" * 60)

    with tempfile.TemporaryDirectory() as temp_dir:

        directory = Path(temp_dir)

        image_a = directory / "image_a.png"
        image_b = directory / "image_b.png"
        image_c = directory / "image_c.png"

        # Create three slightly different images
        create_test_image(image_a, 0)
        create_test_image(image_b, 1)
        create_test_image(image_c, 2)

        file_paths = [
            image_a,
            image_b,
            image_c,
        ]

        detector = NearDuplicateDetector(
            similarity_threshold=8
        )

        groups = detector.find_near_duplicates(
            file_paths
        )

        print("\nFILES:")
        for file_path in file_paths:
            print(f"  {file_path.name}")

        print("\nGROUPS FOUND:")

        for index, (representative_hash, paths) in enumerate(
            groups.items(),
            start=1,
        ):

            print(f"\nGroup {index}")
            print(f"Representative hash: {representative_hash}")

            for path in paths:
                print(f"  {path.name}")

        group_count = detector.get_near_duplicate_group_count(
            groups
        )

        file_count = detector.get_near_duplicate_file_count(
            groups
        )

        print("\nRESULTS")
        print(f"Group count: {group_count}")
        print(f"File count: {file_count}")

        # Expected:
        # All three images should form one connected group.
        assert group_count == 1, (
            f"Expected 1 group, got {group_count}"
        )

        assert file_count == 3, (
            f"Expected 3 files, got {file_count}"
        )

        grouped_files = list(groups.values())[0]

        grouped_names = {
            path.name
            for path in grouped_files
        }

        assert grouped_names == {
            "image_a.png",
            "image_b.png",
            "image_c.png",
        }

        print("\nAll grouping assertions passed.")
        print("Better near-duplicate grouping is working.")


if __name__ == "__main__":
    main()