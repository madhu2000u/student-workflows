from __future__ import annotations

import os
import threading
from pathlib import Path
from typing import Any

from openpyxl import load_workbook

HEADER_MAP: dict[str, str] = {
    "s1 #": "serial_no",
    "sl #": "serial_no",
    "stream": "stream",
    "gr/sec": "grade_section",
    "cmp id": "cmp_id",
    "cmpid": "cmp_id",
    "student name": "student_name",
    "core": "core",
    "5th": "fifth_subject",
    "i/l": "islamic_or_ls",
    "sts": "sts",
    "role": "role",
    "cbse pre-reg": "cbse_pre_reg",
    "wrong email ids": "wrong_email_ids",
    "student email": "student_email",
    "father email": "father_email",
    "mother email": "mother_email",
    "father mobile": "father_mobile",
    "mother mobile": "mother_mobile",
    "email combined": "email_combined",
    "gems id": "gems_id",
}


def normalize_cmp_id(value: Any) -> str:
    """Normalize barcode/Excel Cmp ID values to a clean trimmed string."""
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    text = str(value).strip()
    if text.endswith(".0") and text[:-2].isdigit():
        return text[:-2]
    return text


def clean_cell(value: Any) -> str | int | None:
    """Convert Excel cell values into clean JSON-serializable values."""
    if value is None:
        return None
    if isinstance(value, float) and value.is_integer():
        return int(value)
    if isinstance(value, str):
        stripped = value.strip()
        return stripped if stripped else None
    return value


class ExcelStudentStore:
    """Read-only Excel-backed student directory with mtime auto-reload."""

    def __init__(self, excel_path: str | Path, sheet_name: str | None = None) -> None:
        self.excel_path = Path(excel_path)
        self.sheet_name = sheet_name or os.getenv("EXCEL_SHEET_NAME") or None
        self._lock = threading.Lock()
        self._last_mtime: float | None = None
        self._students: dict[str, dict[str, Any]] = {}
        self.reload(force=True)

    def _ensure_fresh(self) -> None:
        if not self.excel_path.exists():
            return
        current_mtime = self.excel_path.stat().st_mtime
        if self._last_mtime != current_mtime:
            self.reload(force=False)

    def reload(self, force: bool = True) -> int:
        with self._lock:
            if not self.excel_path.exists():
                raise FileNotFoundError(f"Excel file not found: {self.excel_path}")

            current_mtime = self.excel_path.stat().st_mtime
            if not force and self._last_mtime == current_mtime:
                return len(self._students)

            workbook = load_workbook(filename=self.excel_path, read_only=True, data_only=True)
            try:
                if self.sheet_name and self.sheet_name in workbook.sheetnames:
                    sheet = workbook[self.sheet_name]
                else:
                    sheet = workbook.active

                rows = list(sheet.iter_rows(values_only=True))
                if not rows:
                    self._students = {}
                    self._last_mtime = current_mtime
                    return 0

                headers = [
                    str(h).strip() if h is not None else ""
                    for h in rows[0]
                ]
                mapped_keys = [
                    HEADER_MAP.get(h.lower(), h.lower().replace(" ", "_"))
                    for h in headers
                ]

                students: dict[str, dict[str, Any]] = {}
                for row in rows[1:]:
                    if not row or all(cell is None for cell in row):
                        continue
                    record: dict[str, Any] = {}
                    for idx, key in enumerate(mapped_keys):
                        if not key:
                            continue
                        val = row[idx] if idx < len(row) else None
                        if key == "cmp_id":
                            record[key] = normalize_cmp_id(val)
                        else:
                            record[key] = clean_cell(val)

                    cmp_id = record.get("cmp_id")
                    if cmp_id:
                        students[cmp_id] = record

                self._students = students
                self._last_mtime = current_mtime
                return len(self._students)
            finally:
                workbook.close()

    def count(self) -> int:
        self._ensure_fresh()
        with self._lock:
            return len(self._students)

    def get_by_cmp_id(self, cmp_id: str) -> dict[str, Any] | None:
        self._ensure_fresh()
        key = normalize_cmp_id(cmp_id)
        if not key:
            return None
        with self._lock:
            student = self._students.get(key)
            return dict(student) if student is not None else None

    def list_students(self, query: str | None = None) -> list[dict[str, Any]]:
        self._ensure_fresh()
        q = (query or "").strip().lower()
        with self._lock:
            values = list(self._students.values())
        if not q:
            return values
        return [
            s for s in values
            if q in str(s.get("cmp_id", "")).lower()
            or q in str(s.get("student_name", "")).lower()
            or q in str(s.get("grade_section", "")).lower()
        ]

    def update_student(self, cmp_id: str, updates: dict[str, Any]) -> dict[str, Any] | None:
        """Update matching student row directly in the Excel file and refresh cache."""
        target_key = normalize_cmp_id(cmp_id)
        if not target_key:
            return None

        # Never allow changing the primary barcode identifier via inline edit
        clean_updates = {k: v for k, v in updates.items() if k != "cmp_id"}

        with self._lock:
            if not self.excel_path.exists():
                raise FileNotFoundError(f"Excel file not found: {self.excel_path}")

            workbook = load_workbook(filename=self.excel_path)
            try:
                if self.sheet_name and self.sheet_name in workbook.sheetnames:
                    sheet = workbook[self.sheet_name]
                else:
                    sheet = workbook.active

                header_row = next(sheet.iter_rows(min_row=1, max_row=1, values_only=True), None)
                if not header_row:
                    return None

                key_to_col: dict[str, int] = {}
                cmp_col: int | None = None
                for col_idx, raw_header in enumerate(header_row, start=1):
                    header_text = str(raw_header).strip().lower() if raw_header is not None else ""
                    if not header_text:
                        continue
                    mapped = HEADER_MAP.get(header_text, header_text.replace(" ", "_"))
                    key_to_col[mapped] = col_idx
                    if mapped == "cmp_id":
                        cmp_col = col_idx

                if cmp_col is None:
                    raise ValueError("Excel sheet is missing the 'Cmp ID' column")

                target_row: int | None = None
                for row_idx in range(2, sheet.max_row + 1):
                    cell_val = sheet.cell(row=row_idx, column=cmp_col).value
                    if normalize_cmp_id(cell_val) == target_key:
                        target_row = row_idx
                        break

                if target_row is None:
                    return None

                for field, value in clean_updates.items():
                    col_idx = key_to_col.get(field)
                    if col_idx is None:
                        continue
                    cell = sheet.cell(row=target_row, column=col_idx)
                    if isinstance(value, str):
                        stripped = value.strip()
                        cell.value = stripped if stripped else None
                    else:
                        cell.value = value

                tmp_path = self.excel_path.with_suffix(".xlsx.tmp")
                workbook.save(tmp_path)
            finally:
                workbook.close()

            os.replace(tmp_path, self.excel_path)

            # Update cache with newly written row
            self._last_mtime = None

        return self.get_by_cmp_id(target_key)
