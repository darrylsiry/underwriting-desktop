"""The canonical submission schema (see samples/README.md) and value normalization.

Every extractor, deterministic or Claude, produces `FieldValue`s keyed by a
dotted path such as `operations.gross_receipts`; `normalize` turns raw strings
("$6,800,000", "12/01/2026", "Y", "35%") into the schema's types.
"""
import math
import re
from dataclasses import asdict, dataclass
from datetime import datetime

# path -> type: str | int | bool | date | states
FIELDS: dict[str, str] = {
    "applicant.name": "str",
    "applicant.dba": "str",
    "applicant.street": "str",
    "applicant.city": "str",
    "applicant.state": "state",
    "applicant.zip": "str",
    "applicant.fein": "str",
    "applicant.entity_type": "str",
    "applicant.years_in_business": "int",
    "applicant.website": "str",
    "producer.agency": "str",
    "producer.contact": "str",
    "producer.email": "str",
    "producer.phone": "str",
    "policy.effective_date": "date",
    "policy.expiration_date": "date",
    "policy.occurrence_limit": "int",
    "policy.aggregate_limit": "int",
    "policy.products_aggregate_limit": "int",
    "policy.deductible": "int",
    "operations.description": "str",
    "operations.class_code": "str",
    "operations.states": "states",
    "operations.gross_receipts": "int",
    "operations.payroll": "int",
    "operations.employees": "int",
    "operations.subcontracted_pct": "int",
    "operations.subcontractor_coi_required": "bool",
    "operations.residential_pct": "int",
    "operations.new_construction_pct": "int",
    "operations.max_height_ft": "int",
    "operations.wrap_up_projects": "bool",
    "prior.carrier": "str",
    "prior.premium": "int",
}

# Text fields that keep their line breaks; intake shows every other text field on one line (CR-203).
MULTI_LINE = {"operations.description"}

# What the rating service needs before a submission can be rated.
REQUIRED_FOR_RATING = [
    "operations.class_code", "operations.gross_receipts", "operations.states", "applicant.state",
    "policy.occurrence_limit", "policy.aggregate_limit",
]


@dataclass
class FieldValue:
    path: str
    value: object
    confidence: float
    method: str            # 'form_field' | 'claude'
    basis: str             # 'stated' | 'inferred'
    source_document: str
    snippet: str = ""

    def to_dict(self) -> dict:
        return asdict(self)


# Whole words only (the \b): "C" and "Closed - paid" are closed, "Claim open" and "Contested" are not (CR-077).
_OPEN_STATUS = re.compile(r"^(o|open|opn|re-?opened?|pending|litig\w*|in suit|reserved)\b", re.I)
_CLOSED_STATUS = re.compile(r"^(c|cl|clsd|closed|paid|settled|denied|declined|cwp|cwop|withdrawn)\b", re.I)


def normalize_status(raw) -> str:
    """A claim status as carriers write it ("O", "OPEN-LIT", "Reopened", "Closed - paid", "CWP") reduced
    to the two words the underwriting rules test for, "Open" or "Closed". Anything else is kept as
    written, and the web tier treats a status it can't recognize as closed as open."""
    text = str(raw or "").strip()
    if _OPEN_STATUS.match(text):
        return "Open"
    if _CLOSED_STATUS.match(text):
        return "Closed"
    return text


# Pasted into a PDF form, these would travel through to every document and export built from the field
# (CR-134), and Postgres jsonb refuses \u0000, so one left anywhere stops the whole submission being stored (CR-141).
CONTROL_CHARS = re.compile(r"[\x00-\x08\x0b-\x1f\x7f]")


def clean_text(text: object) -> str:
    return CONTROL_CHARS.sub("", str(text or ""))


def scrubbed(value):
    """`value` with control characters out of every string in it, at any depth."""
    if isinstance(value, str):
        return clean_text(value)
    if isinstance(value, list):
        return [scrubbed(v) for v in value]
    if isinstance(value, dict):
        return {scrubbed(k): scrubbed(v) for k, v in value.items()}
    return value


@dataclass
class Loss:
    date: str
    description: str
    incurred: int
    status: str
    source_document: str

    def __post_init__(self):
        self.description = clean_text(self.description)
        self.status = normalize_status(clean_text(self.status))


@dataclass
class UnreadLoss:
    """A claim row that couldn't go in the loss history (no date, or a date or amount that isn't one), kept as written
    so the referral rules can still refer it (CR-226)."""
    date: str
    description: str
    incurred: str
    status: str
    source_document: str


class NormalizeError(ValueError):
    pass


def normalize(path: str, raw) -> object:
    """Convert a raw extracted value to the schema type for `path`; None for blank."""
    kind = FIELDS[path]
    if raw is None or (isinstance(raw, str) and not raw.strip()):
        return None
    text = clean_text(raw).strip()
    if not text:
        return None
    if kind == "str":
        # CR-203: only the description is edited in a multi-line box. A single-line input drops a line break, and
        # the next save recorded the run-together text as the underwriter's correction.
        return text if path in MULTI_LINE else re.sub(r"\s*\n\s*", ", ", text)
    if kind == "state":
        if not re.fullmatch(r"[A-Za-z]{2}", text):
            raise NormalizeError(f"{path}: {text!r} is not a 2-letter state")
        return text.upper()
    if kind == "states":
        states = [s.upper() for s in re.split(r"[\s,;/&]+|\band\b", text, flags=re.I) if s.strip()]
        if not states or not all(re.fullmatch(r"[A-Z]{2}", s) for s in states):
            raise NormalizeError(f"{path}: {text!r} is not a list of 2-letter states")
        return list(dict.fromkeys(states))
    if kind == "int":
        return to_int(text, path)
    if kind == "bool":
        lowered = text.lower()
        if lowered in ("y", "yes", "true", "1", "on"):
            return True
        if lowered in ("n", "no", "false", "0"):
            return False
        raise NormalizeError(f"{path}: {text!r} is not yes/no")
    if kind == "date":
        return to_date(text, path)
    raise AssertionError(kind)


def to_int(text: str, path: str = "value") -> int:
    cleaned = re.sub(r"[$,%\s]|ft\.?$|feet$", "", text, flags=re.I)
    multiplier = 1
    if m := re.fullmatch(r"([\d.]+)([KkMm])", cleaned):
        cleaned, multiplier = m.group(1), 1_000 if m.group(2) in "Kk" else 1_000_000
    try:
        value = float(cleaned) * multiplier
    except ValueError:
        raise NormalizeError(f"{path}: {text!r} is not a number") from None
    # float() accepts "inf", "nan" and "1e999"; money, counts and percentages are never negative.
    if not math.isfinite(value) or value < 0:
        raise NormalizeError(f"{path}: {text!r} is not a valid amount")
    return round(value)


def to_date(text: str, path: str = "value") -> str:
    for fmt in ("%Y-%m-%d", "%m/%d/%Y", "%m/%d/%y", "%B %d, %Y", "%b %d, %Y"):
        try:
            return datetime.strptime(text, fmt).date().isoformat()
        except ValueError:
            continue
    raise NormalizeError(f"{path}: {text!r} is not a date")


def build_submission(values: dict[str, FieldValue], losses: list[Loss]) -> dict:
    """Nest chosen values into the canonical submission shape; missing fields are null."""
    out: dict = {}
    for path, kind in FIELDS.items():
        section, name = path.split(".")
        value = values[path].value if path in values else None
        if value is None and kind == "str":
            value = ""
        out.setdefault(section, {})[name] = value
    out["loss_history"] = [
        {"date": loss.date, "description": loss.description, "incurred": loss.incurred, "status": loss.status}
        for loss in sorted(losses, key=lambda loss: loss.date)
    ]
    return {k: out[k] for k in ("applicant", "producer", "policy", "operations", "loss_history", "prior")}
