
import csv
import os
import shutil
from dataclasses import dataclass
from pathlib import Path

import pymupdf
import pytesseract
from docx import Document
from openpyxl import load_workbook
from pdf2image import convert_from_path
from pytesseract import Output


@dataclass
class ExtractedContent:
    """Represents content extracted from a file."""

    file_path: str
    file_type: str
    text: str
    character_count: int
    word_count: int
    extraction_method: str
    extraction_status: str


class ContentExtractor:
    """Extract searchable text from supported files."""

    SUPPORTED_TEXT_EXTENSIONS = {
        ".txt",
        ".pdf",
        ".docx",
        ".csv",
        ".xlsx",
    }

    DEFAULT_TESSERACT_PATH = (
        r"C:\Program Files\Tesseract-OCR\tesseract.exe"
    )

    DEFAULT_POPPLER_PATH = (
        r"C:\Users\AMD\Downloads\Release-26.09.0-0"
        r"\poppler-26.09.0\Library\bin"
    )

    def __init__(self):
        """Configure OCR dependencies."""

        tesseract_path = (
            os.environ.get("TESSERACT_CMD")
            or shutil.which("tesseract")
        )

        if not tesseract_path and Path(
            self.DEFAULT_TESSERACT_PATH
        ).is_file():
            tesseract_path = self.DEFAULT_TESSERACT_PATH

        if tesseract_path:
            pytesseract.pytesseract.tesseract_cmd = (
                tesseract_path
            )

        poppler_path = os.environ.get("POPPLER_PATH")

        if not poppler_path and not shutil.which("pdftoppm"):
            if Path(self.DEFAULT_POPPLER_PATH).is_dir():
                poppler_path = self.DEFAULT_POPPLER_PATH

        self.poppler_path = poppler_path

    def extract(self, file_path: Path) -> ExtractedContent:
        """Extract content and report the extraction status."""

        file_path = Path(file_path)

        if not file_path.exists():
            raise FileNotFoundError(
                f"File does not exist: {file_path}"
            )

        if not file_path.is_file():
            raise ValueError(
                f"Path is not a file: {file_path}"
            )

        extension = file_path.suffix.lower()

        if extension not in self.SUPPORTED_TEXT_EXTENSIONS:
            raise ValueError(
                f"Unsupported content type: {extension}"
            )

        if extension == ".txt":
            text = self._extract_text_file(file_path)
            method = "text"

        elif extension == ".pdf":
            text, method = self._extract_pdf_file(file_path)

        elif extension == ".docx":
            text = self._extract_docx_file(file_path)
            method = "docx_text"

        elif extension == ".csv":
            text = self._extract_csv_file(file_path)
            method = "csv"

        elif extension == ".xlsx":
            text = self._extract_xlsx_file(file_path)
            method = "xlsx"

        else:
            raise ValueError(
                f"Unsupported content type: {extension}"
            )

        status = "success" if text.strip() else "no_text"

        return ExtractedContent(
            file_path=str(file_path.resolve()),
            file_type=extension,
            text=text,
            character_count=len(text),
            word_count=len(text.split()),
            extraction_method=method,
            extraction_status=status,
        )

    def _extract_text_file(self, file_path: Path) -> str:
        """Extract text from a plain text file."""

        try:
            return file_path.read_text(encoding="utf-8")
        except UnicodeDecodeError:
            return file_path.read_text(
                encoding="utf-8",
                errors="replace",
            )

    @staticmethod
    def _is_meaningful_ocr(
        text: str,
        confidence_scores: list[float],
    ) -> bool:
        """Reject OCR output with weak text and confidence signals."""

        if not text.strip() or not confidence_scores:
            return False

        words = text.split()

        alphanumeric_count = sum(
            character.isalnum()
            for character in text
        )

        valid_words = sum(
            any(character.isalpha() for character in word)
            for word in words
        )

        average_confidence = (
            sum(confidence_scores) / len(confidence_scores)
        )

        high_confidence_ratio = (
            sum(score >= 60 for score in confidence_scores)
            / len(confidence_scores)
        )

        return (
            alphanumeric_count >= 30
            and valid_words >= 5
            and average_confidence >= 45
            and high_confidence_ratio >= 0.35
        )

    def _extract_pdf_file(
        self, file_path: Path
    ) -> tuple[str, str]:
        """Extract selectable PDF text, then try quality-checked OCR."""

        with pymupdf.open(file_path) as document:
            pages_text = [
                page.get_text().strip()
                for page in document
            ]

        # Prefer selectable text whenever it exists.
        if any(pages_text):
            return "\n".join(
                text for text in pages_text if text
            ), "pdf_text"

        # OCR is a fallback for image-based PDFs.
        try:
            pytesseract.get_tesseract_version()
        except Exception as exc:
            raise RuntimeError(
                "Tesseract OCR is unavailable. "
                "Configure TESSERACT_CMD."
            ) from exc

        with pymupdf.open(file_path) as document:
            page_count = len(document)

        accepted_pages = []

        for page_number in range(1, page_count + 1):
            images = convert_from_path(
                str(file_path),
                first_page=page_number,
                last_page=page_number,
                dpi=200,
                poppler_path=self.poppler_path,
            )

            try:
                if not images:
                    continue

                data = pytesseract.image_to_data(
                    images[0],
                    lang="eng",
                    config="--oem 3 --psm 6",
                    output_type=Output.DICT,
                )

                page_words = []
                confidence_scores = []

                for word, confidence in zip(
                    data["text"],
                    data["conf"],
                ):
                    word = word.strip()

                    if not word:
                        continue

                    try:
                        score = float(confidence)
                    except (TypeError, ValueError):
                        continue

                    if score < 0:
                        continue

                    page_words.append(word)
                    confidence_scores.append(score)

                page_text = " ".join(page_words)

                if self._is_meaningful_ocr(
                    page_text,
                    confidence_scores,
                ):
                    accepted_pages.append(page_text)

            finally:
                for image in images:
                    image.close()

        if not accepted_pages:
            return "", "pdf_ocr"

        return "\n".join(accepted_pages), "pdf_ocr"

    def _extract_docx_file(self, file_path: Path) -> str:
        """Extract text from DOCX paragraphs and tables."""

        document = Document(file_path)
        text_parts = []

        for paragraph in document.paragraphs:
            if paragraph.text.strip():
                text_parts.append(paragraph.text)

        for table in document.tables:
            for row in table.rows:
                cells = [
                    cell.text.strip()
                    for cell in row.cells
                ]
                text_parts.append(" | ".join(cells))

        return "\n".join(text_parts)

    def _extract_csv_file(self, file_path: Path) -> str:
        """Extract searchable text from CSV rows."""

        text_parts = []

        with file_path.open(
            "r",
            encoding="utf-8-sig",
            errors="replace",
            newline="",
        ) as csv_file:
            reader = csv.reader(csv_file)

            for row in reader:
                text_parts.append(" | ".join(row))

        return "\n".join(text_parts)

    def _extract_xlsx_file(self, file_path: Path) -> str:
        """Extract searchable text from all Excel worksheets."""

        text_parts = []

        workbook = load_workbook(
            filename=file_path,
            read_only=True,
            data_only=True,
        )

        try:
            for worksheet in workbook.worksheets:
                text_parts.append(
                    f"Worksheet: {worksheet.title}"
                )

                for row in worksheet.iter_rows(values_only=True):
                    values = [
                        str(value)
                        for value in row
                        if value is not None
                    ]

                    if values:
                        text_parts.append(" | ".join(values))

        finally:
            workbook.close()

        return "\n".join(text_parts)
