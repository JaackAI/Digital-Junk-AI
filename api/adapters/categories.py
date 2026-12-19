"""Category normalization.

The existing ``files.category`` column is always ``NULL`` (``save_file`` passes
``None`` and nothing else writes it). We do not add categorisation logic in
this milestone; instead unknown or missing categories are presented as
``Other`` so the contract is stable and honest.
"""

from __future__ import annotations

from api.schemas.records import StorageCategory

CANONICAL_CATEGORIES: tuple[StorageCategory, ...] = (
    "Images",
    "Video",
    "Audio",
    "Documents",
    "Archives",
    "Code",
    "Other",
)

_CANONICAL_BY_LOWER = {c.lower(): c for c in CANONICAL_CATEGORIES}

# Common alternate spellings we accept without inventing new categories.
_ALIASES = {
    "image": "Images",
    "images": "Images",
    "photo": "Images",
    "photos": "Images",
    "pictures": "Images",
    "video": "Video",
    "videos": "Video",
    "audio": "Audio",
    "music": "Audio",
    "document": "Documents",
    "documents": "Documents",
    "docs": "Documents",
    "archive": "Archives",
    "archives": "Archives",
    "compressed": "Archives",
    "code": "Code",
    "source": "Code",
    "other": "Other",
    "unknown": "Other",
    "null": "Other",
}

_EXTENSION_CATEGORIES = {
    # images
    ".jpg": "Images",
    ".jpeg": "Images",
    ".png": "Images",
    ".webp": "Images",
    # documents
    ".pdf": "Documents",
    ".txt": "Documents",
    ".docx": "Documents",
    ".csv": "Documents",
    ".xlsx": "Documents",
}


def normalize_category(value: str | None) -> StorageCategory:
    """Return a canonical category, mapping NULL/unknown to ``Other``."""

    if value is None:
        return "Other"

    text = str(value).strip()
    if not text:
        return "Other"

    canonical = _CANONICAL_BY_LOWER.get(text.lower())
    if canonical is not None:
        return canonical

    alias = _ALIASES.get(text.lower())
    if alias is not None:
        return alias  # type: ignore[return-value]

    return "Other"


def category_from_extension(extension: str | None) -> StorageCategory:
    """Best-effort category for a file extension.

    Only used where there is no stored category. Unknown extensions map to
    ``Other``; this does not write anything back to the database.
    """

    if not extension:
        return "Other"

    suffix = str(extension).strip().lower()
    if not suffix.startswith("."):
        suffix = f".{suffix}"

    return _EXTENSION_CATEGORIES.get(suffix, "Other")  # type: ignore[return-value]
