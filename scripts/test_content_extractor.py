from pathlib import Path

from app.content.content_extractor import ContentExtractor


def main():
    file_path = Path("test_content.txt")

    extractor = ContentExtractor()
    result = extractor.extract(file_path)

    print("Content Extraction Test")
    print("-" * 30)
    print(f"File: {result.file_path}")
    print(f"Type: {result.file_type}")
    print(f"Characters: {result.character_count}")
    print(f"Words: {result.word_count}")
    print(f"Text: {result.text.strip()}")

    assert result.file_type == ".txt"
    assert result.character_count > 0
    assert result.word_count > 0
    assert "Digital Junk AI" in result.text

    print("-" * 30)
    print("All content extraction tests passed.")


if __name__ == "__main__":
    main()