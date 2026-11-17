"""Read-only Q4 extraction for the pinned, reviewed catalogue. Requires existing openpyxl."""
import argparse
import hashlib
import json
import unicodedata
from pathlib import Path

from openpyxl import load_workbook

SOURCE_SHA256 = '5ba9f9e890ec631e7a00b11b1312e3a964c7ac7a9ac28782dd881db0ff3088d8'
DEEP_ANALYZE_ROWS = {261, 262, 263, 264, 265}


def has_name(value):
    return any(char.isalnum() for char in unicodedata.normalize('NFKC', value))


def extract(workbook_path):
    digest = hashlib.sha256(workbook_path.read_bytes()).hexdigest()
    if digest != SOURCE_SHA256:
        raise ValueError('Unexpected workbook SHA-256; do not import a different source without review')
    workbook = load_workbook(workbook_path, read_only=True, data_only=True)
    try:
        sheet = workbook['Каталог Q4']
        rows = []
        for number, cells in enumerate(sheet.iter_rows(min_row=2, max_col=28, values_only=True), start=2):
            group, name = str(cells[0] or '').strip(), str(cells[1] or '').strip()
            # Row 23 has a '-' placeholder; its explicit Suite is the single Test name.
            effective = name if has_name(name) else group if cells[2] or cells[3] else ''
            if not effective:
                continue
            row = {
                'row': number,
                'effective_test_name': effective,
                'suite_name': group or name,
                'size_raw': cells[27],
                'source_examples_text': cells[24],
            }
            # Only this five-row consensus is used for a Suite description import.
            if number in DEEP_ANALYZE_ROWS:
                row['dataset_or_benchmark_description'] = cells[2]
            rows.append(row)
        return {'summary': {'source_sha256': digest}, 'source_rows': rows}
    finally:
        workbook.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('workbook', type=Path, help='Original Каталог Q4.xlsx supplied by its author')
    parser.add_argument('--output', type=Path, required=True, help='New JSON path; never overwrites a prior extraction')
    args = parser.parse_args()
    result = extract(args.workbook)
    with args.output.open('x', encoding='utf-8') as stream:
        json.dump(result, stream, ensure_ascii=False, indent=2)
        stream.write('\n')
    print(f'Read-only extraction: {len(result["source_rows"])} rows, SHA-256 {SOURCE_SHA256}')


if __name__ == '__main__':
    main()
