"""Log redaction for secrets that must never reach logs.

The upload ticket and bearer token are credentials. A logging filter strips
them from record arguments and formatted messages so neither access-style nor
error-style logs can leak them.
"""

from __future__ import annotations

import logging
import re

_REDACTED = "[redacted]"
_PATTERNS = (
    re.compile(r"(?i)(authorization\s*[:=]\s*)(bearer\s+)?\S+"),
    re.compile(r"(?i)(x-upload-ticket\s*[:=]\s*)\S+"),
)


class SecretRedactionFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.msg, str):
            record.msg = redact(record.msg)
        if isinstance(record.args, tuple):
            record.args = tuple(
                redact(value) if isinstance(value, str) else value
                for value in record.args
            )
        return True


def redact(text: str) -> str:
    result = text
    for pattern in _PATTERNS:
        result = pattern.sub(lambda match: match.group(1) + _REDACTED, result)
    return result


def install_filter() -> None:
    target = logging.getLogger("digital_junk")
    if not any(isinstance(item, SecretRedactionFilter) for item in target.filters):
        target.addFilter(SecretRedactionFilter())
