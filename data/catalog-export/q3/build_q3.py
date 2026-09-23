"""Build the deployable Q3 catalogue and an auditable row-level export.

The workbook is read only. The export never queries or changes a database.
Run with the bundled Python runtime used for spreadsheet analysis.
"""

from __future__ import annotations

from collections import Counter, defaultdict
from copy import deepcopy
import csv
import hashlib
import json
from pathlib import Path
import re
from urllib.parse import urlparse

import openpyxl


HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
WORKBOOK = HERE / "Группы бенчмарков. Каталог.xlsx"
SHEET = "GigaMetrics x Каталог Q3"
PARENT_ONLY_ROWS = set(range(274, 307))
TEST_ROWS = set(range(2, 274))
MERGE_PAIRS = [(56, 99), (58, 103), (73, 129), (74, 132), (112, 113)]
EDITORIAL_PARENT_SUFFIX = " (есть у Артёма в NextGen, проверить)"
ALIASES = {
    "Русский": ["Russian", "ru"],
    "Английский": ["English", "en"],
    "Мульти": ["Мультиязычный", "Multilingual", "multilingual"],
    "Текст": ["Text", "text"],
    "Изображение": ["Image", "image"],
    "Аудио": ["Audio", "audio"],
    "Видео": ["Video", "video"],
    "Код": ["Code", "code"],
    "few-shot": ["Few shot"],
    "Few shot": ["few-shot"],
    "reasoning": ["Reasoning"],
    "Reasoning": ["reasoning"],
    "tools": ["Tools"],
    "Tools": ["tools"],
    "long context": ["Long context"],
    "Long context": ["long context"],
    "multi-turn": ["Multi-turn"],
    "Multi-turn": ["multi-turn"],
}
LOOKUPS = {
    "difficultyId": ("F", "difficulties", False),
    "macroGroupId": ("I", "macroGroups", False),
    "subGroupIds": ("J", "subGroups", True),
    "abilityTaxonIds": ("K", "abilityTaxons", True),
    "domainIds": ("M", "domains", True),
    "subdomainIds": ("N", "subdomains", True),
    "languageId": ("R", "languages", False),
    "modalityIds": ("O+Q", "modalities", True),
    "taskTypeId": ("P", "taskTypes", False),
    "capabilityIds": ("Z", "capabilities", True),
}
SINGLE_FIELDS = {"difficultyId", "macroGroupId", "languageId", "taskTypeId"}
DESCRIPTIONS = {
    "F": "Для многозначного уровня выбран первый конкретный элемент исходного списка.",
    "I": "DTO допускает одну макрогруппу; выбран первый элемент исходного списка.",
    "R": "DTO допускает один язык; выбран первый элемент исходного списка.",
    "P": "DTO допускает один тип выхода; выбран первый элемент исходного списка.",
}


def dump(name: str, value: object) -> None:
    (HERE / name).write_text(json.dumps(value, ensure_ascii=False, indent=2, default=str) + "\n", encoding="utf-8")


def clean(value: object) -> object:
    return value.strip() if isinstance(value, str) else value


def text(value: object) -> str | None:
    value = clean(value)
    if value is None or value == "":
        return None
    return str(value)


def split(value: object) -> list[str]:
    value = text(value)
    if not value:
        return []
    # Excel notes sometimes contain line breaks inside quoted list labels.
    flat = value.replace("\r", " ").replace("\n", " ")
    return list(dict.fromkeys(part.strip() for part in next(csv.reader([flat], skipinitialspace=True)) if part.strip()))


def split_features(value: object) -> list[str]:
    value = text(value)
    return split(value.replace(";", ",")) if value else []


def urls(value: object) -> list[str]:
    value = text(value)
    if not value:
        return []
    found = []
    for match in re.findall(r"https?://[^\s<>\"']+", value):
        candidate = match.rstrip(".,;)")
        if urlparse(candidate).hostname and candidate not in found:
            found.append(candidate)
    return found


def source_row(sheet: openpyxl.worksheet.worksheet.Worksheet, row: int, headers: list[str]) -> dict:
    cells = [sheet.cell(row, col) for col in range(1, 28)]
    values = {openpyxl.utils.get_column_letter(index): cell.value for index, cell in enumerate(cells, 1)}
    hyperlinks = {}
    for cell in cells:
        if cell.hyperlink:
            link = cell.hyperlink
            target = link.target or ""
            if link.location and "#" not in target:
                target += "#" + link.location.lstrip("#")
            hyperlinks[cell.column_letter] = target
    return {
        "excelRow": row,
        "sheet": SHEET,
        "hidden": bool(sheet.row_dimensions[row].hidden),
        "values": values,
        "valuesByHeader": dict(zip(headers, [cell.value for cell in cells])),
        "hyperlinks": hyperlinks,
        "comments": {cell.column_letter: cell.comment.text for cell in cells if cell.comment},
        "formulas": {cell.column_letter: cell.value for cell in cells if cell.data_type == "f"},
    }


def domain_index(book: openpyxl.Workbook) -> dict[str, list[str]]:
    sheet = book["Домены и Поддомены"]
    parents: dict[str, set[str]] = defaultdict(set)
    parent = None
    for row in range(2, sheet.max_row + 1):
        if text(sheet.cell(row, 1).value):
            parent = text(sheet.cell(row, 1).value)
        child = text(sheet.cell(row, 2).value)
        if parent and child:
            parents[child.casefold()].add(parent)
    return {label: sorted(values) for label, values in parents.items()}


def main() -> None:
    book = openpyxl.load_workbook(WORKBOOK, data_only=False)
    sheet = book[SHEET]
    headers = [str(sheet.cell(1, col).value) for col in range(1, 28)]
    rows = {row: source_row(sheet, row, headers) for row in range(2, sheet.max_row + 1)}
    actual_tests = {row for row, source in rows.items() if text(source["values"]["B"])}
    actual_parent_only = {row for row, source in rows.items() if text(source["values"]["A"]) and not text(source["values"]["B"])}
    if actual_tests != TEST_ROWS or actual_parent_only != PARENT_ONLY_ROWS:
        raise ValueError(f"Q3 row coverage changed: tests={sorted(actual_tests ^ TEST_ROWS)}, parents={sorted(actual_parent_only ^ PARENT_ONLY_ROWS)}")
    if any(not text(rows[row]["values"]["C"]) for row in TEST_ROWS):
        raise ValueError("A Q3 test lacks the required source description")

    merged_into: dict[int, int] = {}
    duplicate_log = []
    for first, second in MERGE_PAIRS:
        left, right = rows[first]["values"], rows[second]["values"]
        differences = [column for column in left if left[column] != right[column]]
        expected = ["L"] if (first, second) == (74, 132) else []
        if differences != expected:
            raise ValueError(f"Duplicate policy must be reviewed for rows {first}/{second}: {differences}")
        merged_into[second] = first
        duplicate_log.append({"primaryRow": first, "mergedRow": second, "differentColumns": differences,
                              "policy": "combine distinct ability tags" if differences else "identical source rows"})

    dto = (ROOT / "src/catalog/benchmark-test/dto/createBenchmarkTest.dto.ts").read_text(encoding="utf-8")
    dto_body = dto.split("export class CreateBenchmarkTestDto {", 1)[1]
    fields = re.findall(r"^  (\w+)[?!]: ([^;]+);", dto_body, re.M)
    if len(fields) != 52:
        raise ValueError(f"CreateBenchmarkTestDto changed: expected 52 fields, got {len(fields)}")
    array_fields = {name for name, kind in fields if kind.endswith("[]")}
    old_translations = json.loads((HERE.parent / "name-translations.json").read_text(encoding="utf-8"))["mapping"]
    q3_translation_records = json.loads((HERE / "name-translations.json").read_text(encoding="utf-8"))["records"]
    q3_translations = {}
    for translated in q3_translation_records:
        name = translated["name"]
        row = translated["excelRow"]
        if name not in {text(rows[row]["values"]["A"]), text(rows[row]["values"]["B"])}:
            raise ValueError(f"Q3 translation is stale at row {row}: {name}")
        if name in q3_translations:
            raise ValueError(f"Duplicate Q3 translation for {name}")
        q3_translations[name] = translated["nameEn"]
    translations = dict(old_translations) | q3_translations

    def english(name: str) -> tuple[str, str]:
        if name in translations:
            return translations[name], "explicit_q3_translation" if name in q3_translations else "existing_translation"
        if re.search(r"[А-Яа-яЁё]", name):
            return name, "source_literal_fallback_no_english_translation"
        return name, "source_technical_identifier"

    suite_index: dict[str, int] = {}
    suites = []
    suite_sources: list[list[int]] = []
    records = []
    tests = []
    single_selections = []
    source_subdomains = domain_index(book)
    subdomain_audit = []
    missing_translations = []
    invalid_urls = []
    giga_metrics_link_variants = []
    unimported_counts = Counter()

    def add_suite(name: str, row: int, origin: str, raw: str | None = None) -> int:
        index = suite_index.get(name.casefold())
        if index is None:
            name_en, translation_origin = english(name)
            index = len(suites)
            suite_index[name.casefold()] = index
            suites.append({"name": name, "nameEn": name_en})
            suite_sources.append([])
            if translation_origin == "source_literal_fallback_no_english_translation":
                missing_translations.append({"kind": "benchmark", "excelRow": row, "name": name})
        suite_sources[index].append(row)
        return index

    for row in sorted(TEST_ROWS - set(merged_into)):
        source = rows[row]
        value = source["values"]
        member_rows = [row] + [other for other, primary in merged_into.items() if primary == row]
        raw_name = text(value["B"])
        source_suite = text(value["A"])
        if row == 140:
            if raw_name != "POLLUX (ДУБЛИКАТ, есть в NextGenAI Framework)":
                raise ValueError("Review changed editorial title at Q3 row 140")
            name, name_origin = "POLLUX", "source_B_without_editorial_duplicate_note"
        elif raw_name == "-":
            if not source_suite:
                raise ValueError(f"Row {row}: placeholder B has no A fallback")
            name, name_origin = source_suite, "source_parent_name_instead_of_dash_placeholder"
        else:
            name, name_origin = raw_name, "source_B"
        suite_name = source_suite or name
        if not suite_name:
            raise ValueError(f"Row {row}: no parent or test name")
        suite_id = add_suite(suite_name, row, "A" if source_suite else "B")
        name_en, en_origin = english(name)
        if en_origin == "source_literal_fallback_no_english_translation":
            missing_translations.append({"kind": "test", "excelRow": row, "name": name})
        body = {field: ([] if field in array_fields else None) for field, _ in fields}
        body.update({
            "name": name, "nameEn": name_en, "description": text(value["C"]),
            "taskDescription": text(value["D"]), "knowledgeLevel": text(value["E"]),
            "confidentialityLevel": "K4" if text(value["H"]) == "Публичный (К4)" else text(value["H"]),
            "recommendedMetricsDescription": text(value["S"]),
            "evaluationLogic": text(value["T"]),
            "humanBaseline": value["Y"] if isinstance(value["Y"], (int, float)) and not isinstance(value["Y"], bool) else None,
            "humanBaselineNotes": text(value["Y"]) if not isinstance(value["Y"], (int, float)) or isinstance(value["Y"], bool) else None,
            # S recommends metrics but does not define scoring direction/primary.
            # Creating concrete MetricDefinition rows would assert facts absent in Q3.
            "metrics": [],
        })
        source_labels = {"O": split(value["O"]), "Q": split(value["Q"])}
        modalities = list(dict.fromkeys(source_labels["O"] + source_labels["Q"]))
        bindings = {}
        for field, (column, dictionary, many) in LOOKUPS.items():
            labels = modalities if column == "O+Q" else split_features(value[column]) if column == "Z" else split(value[column])
            original_labels = list(labels)
            selection = None
            if field in SINGLE_FIELDS and len(labels) > 1:
                if field == "difficultyId":
                    concrete = [label for label in labels if label != "нет оценки"]
                    selected = (concrete or labels)[0]
                else:
                    selected = labels[0]
                labels = [selected]
                selection = {"selectedLabel": selected, "reason": DESCRIPTIONS[column]}
                single_selections.append({"excelRow": row, "field": field, "sourceLabels": original_labels, **selection})
            if field == "subdomainIds":
                labels = []  # Current seed validator explicitly disallows unapproved parent links.
                unimported_counts["subdomainIds"] += len(original_labels)
            if field == "subGroupIds":
                labels = []  # No authoritative macro-group -> subgroup relation in the workbook.
                unimported_counts["subGroupIds"] += len(original_labels)
            binding = {
                "dictionary": dictionary, "raw": [text(value["O"]), text(value["Q"])] if column == "O+Q" else text(value[column]),
                "labels": labels, "many": many, "sourceLabels": original_labels,
                "aliases": {label: ALIASES[label] for label in labels if label in ALIASES},
                "requiresMappingApproval": field in {"subGroupIds", "subdomainIds"},
            }
            if selection:
                binding["selection"] = selection
            bindings[field] = binding
        body["skills"] = split(value["J"])  # Literal tags remain searchable while subgroup IDs are unconfirmed.
        tags = []
        for member in member_rows:
            tags.extend(split(rows[member]["values"]["L"]))
        body["abilityTags"] = list(dict.fromkeys(tags))
        references = []
        for member in member_rows:
            for url in urls(rows[member]["values"]["U"]):
                if url not in [entry["url"] for entry in references]:
                    references.append({"title": "Source", "url": url})
            hyperlink = rows[member]["hyperlinks"].get("U")
            if hyperlink and hyperlink not in [entry["url"] for entry in references]:
                if urlparse(hyperlink).hostname:
                    references.append({"title": "Source hyperlink", "url": hyperlink})
                else:
                    invalid_urls.append({"excelRow": member, "column": "U", "value": hyperlink})
        body["references"] = references
        set_urls = urls(value["V"])
        hyperlink = source["hyperlinks"].get("V")
        body["gigaMetricsCodebaseUrl"] = set_urls[0] if set_urls else (hyperlink if hyperlink and urlparse(hyperlink).hostname else None)
        for other_url in set_urls[1:] + ([hyperlink] if hyperlink and hyperlink != body["gigaMetricsCodebaseUrl"] else []):
            if urlparse(other_url).hostname and other_url not in [entry["url"] for entry in references]:
                references.append({"title": "GigaMetrics cell hyperlink", "url": other_url})
            elif not urlparse(other_url).hostname:
                invalid_urls.append({"excelRow": row, "column": "V", "value": other_url})
        if len(set_urls) > 1 or (hyperlink and hyperlink != body["gigaMetricsCodebaseUrl"]):
            giga_metrics_link_variants.append({"excelRow": row, "displayedUrls": set_urls,
                                                "hyperlink": hyperlink,
                                                "primaryCodebaseUrl": body["gigaMetricsCodebaseUrl"],
                                                "secondaryUrlsInReferences": [entry["url"] for entry in references
                                                                              if entry["url"] in set_urls[1:] or entry["url"] == hyperlink]})
        body["gigaMetricLaunchCommand"] = text(value["W"]) if text(value["W"]) not in {"-'", "-"} else None
        if text(value["X"]):
            unimported_counts["freeformExamples"] += 1
        if text(value["AA"]):
            unimported_counts["deprecatedImportance"] += 1
        if text(value["G"]):
            unimported_counts["educationLevel"] += 1
        domain_labels = split(value["M"])
        for subdomain in split(value["N"]):
            parents = source_subdomains.get(subdomain.casefold(), [])
            matching = [parent for parent in parents if parent in domain_labels]
            subdomain_audit.append({"excelRow": row, "subdomain": subdomain,
                                    "dictionaryParents": parents, "sourceRowDomains": domain_labels,
                                    "status": "exact_parent_selected" if len(matching) == 1 else
                                              "parent_not_selected" if parents and not matching else
                                              "unknown_subdomain" if not parents else "ambiguous_parent",
                                    "matchingParent": matching[0] if len(matching) == 1 else None})
        tests.append(body)
        records.append({
            "index": len(tests) - 1, "excelRow": row, "sourceRows": member_rows, "sheet": SHEET,
            "benchmarkIndex": suite_id, "sourceSuiteName": source_suite, "suiteName": suite_name,
            "suiteNameOrigin": "source_A" if source_suite else "source_B_for_blank_A",
            "sourceTestName": raw_name, "testNameOrigin": name_origin, "nameEnOrigin": en_origin,
            "lookupBindings": bindings,
            "sourceValues": {str(member): rows[member]["values"] for member in member_rows},
            "sourceHyperlinks": {str(member): rows[member]["hyperlinks"] for member in member_rows},
            "sourceComments": {str(member): rows[member]["comments"] for member in member_rows},
            "unimportedSourceColumns": [column for column in ["G", "N", "X", "AA"] if text(value[column])],
        })

    parent_only_records = []
    for row in sorted(PARENT_ONLY_ROWS):
        raw = text(rows[row]["values"]["A"])
        name = raw.removesuffix(EDITORIAL_PARENT_SUFFIX) if row in {286, 296, 300} else raw
        if row in {286, 296, 300} and name == raw:
            raise ValueError(f"Expected Q3 editorial parent suffix at row {row}")
        index = add_suite(name, row, "A_only", raw)
        parent_only_records.append({"excelRow": row, "benchmarkIndex": index, "sourceName": raw,
                                    "exportedName": name, "sourceValues": rows[row]["values"]})

    names = [suite["name"].casefold() for suite in suites]
    names_en = [suite["nameEn"].casefold() for suite in suites]
    if len(names) != len(set(names)) or len(names_en) != len(set(names_en)):
        raise ValueError("Benchmark identity collision")
    for field in ("name", "nameEn"):
        identities = [(record["benchmarkIndex"], body[field].casefold())
                      for record, body in zip(records, tests)]
        if len(identities) != len(set(identities)):
            raise ValueError(f"Test {field} identity collision within a benchmark")
    if len(suites) != 94 or len(tests) != 267:
        raise ValueError(f"Unexpected Q3 counts: benchmarks={len(suites)}, tests={len(tests)}")

    workbook_hash = hashlib.sha256(WORKBOOK.read_bytes()).hexdigest()
    catalog = {"benchmarks": suites, "benchmarkTests": tests}
    manifest = {
        "status": "deployable_with_documented_unmapped_fields", "sourceFile": WORKBOOK.name,
        "sheet": SHEET, "headerRow": 1, "sha256": workbook_hash,
        "testSourceRowCount": len(TEST_ROWS), "testCount": len(tests),
        "parentOnlyRowCount": len(PARENT_ONLY_ROWS), "benchmarkCount": len(suites),
        "duplicateMerges": duplicate_log, "parentOnlyRecords": parent_only_records,
        "singleValueSelections": single_selections, "records": records,
        "identityCollisions": [],
    }
    dump("source-rows.json", [rows[row] for row in sorted(rows)])
    dump("catalog-api.json", catalog)
    dump("catalog-import-manifest.json", manifest)
    dump("subdomain-audit.json", subdomain_audit)
    relation_plan = {
        "status": "review_only_not_applied_to_seed",
        "subgroups": [
            {"excelRow": record["excelRow"], "sourceRows": record["sourceRows"],
             "sourceMacroGroups": record["lookupBindings"]["macroGroupId"]["sourceLabels"],
             "selectedMacroGroup": (record["lookupBindings"]["macroGroupId"]["labels"] or [None])[0],
             "labels": record["lookupBindings"]["subGroupIds"]["sourceLabels"]}
            for record in records
        ],
        "subdomains": subdomain_audit,
    }
    dump("relation-plan.json", relation_plan)
    dump("export-audit.json", {
        "sourceFile": WORKBOOK.name, "sheet": SHEET, "sha256": workbook_hash,
        "testSourceRows": sorted(TEST_ROWS), "parentOnlyRows": sorted(PARENT_ONLY_ROWS),
        "exportedTests": len(tests), "exportedBenchmarks": len(suites),
        "duplicateMerges": duplicate_log, "singleValueSelections": len(single_selections),
        "subdomainStatuses": dict(Counter(item["status"] for item in subdomain_audit)),
        "subdomainOccurrences": len(subdomain_audit), "unimportedSourceCounts": dict(unimported_counts),
        "missingEnglishTranslations": missing_translations, "invalidUrls": invalid_urls,
        "gigaMetricsLinkVariants": giga_metrics_link_variants,
        "fieldPolicy": {
            "C": "description", "D": "taskDescription", "E": "knowledgeLevel", "F": "difficultyId by label",
            "G": "source only: education level does not equal DTO knowledgeLevel",
            "H": "confidentialityLevel; public K4 normalized to K4", "I": "macroGroupId by first source label",
            "J": "skills as literal labels; subgroup ID unimported", "K": "abilityTaxonIds by label",
            "L": "abilityTags", "M": "domainIds by label", "N": "unimported subdomain IDs; see subdomain-audit.json",
            "O,Q": "combined unique modalityIds; direction preserved in sourceValues", "P": "taskTypeId by first source label",
            "R": "languageId by first source label", "S": "recommendedMetricsDescription only; scoring metrics not inferred",
            "T": "evaluationLogic", "U": "references", "V": "gigaMetricsCodebaseUrl when valid URL",
            "W": "gigaMetricLaunchCommand when contentful", "X": "source only: freeform example has no assured input/output pair",
            "Y": "humanBaseline for numeric cells; other source text in humanBaselineNotes", "Z": "capabilityIds by exact source labels, with few-shot/Few shot alias",
            "AA": "source only: column explicitly marked no longer current",
        },
    })
    # Reuse the exact release bundle shape consumed by backend/catalog-seed.
    catalog_bytes = (HERE / "catalog-api.json").read_bytes()
    manifest_bytes = (HERE / "catalog-import-manifest.json").read_bytes()
    bundle = {
        "formatVersion": 1,
        "source": {"file": WORKBOOK.name, "sheet": SHEET, "sha256": workbook_hash,
                   "catalogSha256": hashlib.sha256(catalog_bytes).hexdigest(),
                   "manifestSha256": hashlib.sha256(manifest_bytes).hexdigest()},
        "benchmarks": suites,
        "benchmarkTests": [{"excelRow": record["excelRow"], "benchmarkIndex": record["benchmarkIndex"],
                            "body": body,
                            "lookupBindings": {field: {key: deepcopy(binding[key]) for key in
                                               ("dictionary", "labels", "many", "aliases", "sourceLabels", "requiresMappingApproval")
                                               if key in binding} | ({"selection": binding["selection"]} if "selection" in binding else {})
                                               for field, binding in record["lookupBindings"].items()}}
                           for record, body in zip(records, tests)],
    }
    dump("catalog-seed.json", bundle)
    print(json.dumps({"benchmarks": len(suites), "tests": len(tests), "sourceTestRows": len(TEST_ROWS),
                      "parentOnlyRows": len(PARENT_ONLY_ROWS), "subdomains": dict(Counter(x["status"] for x in subdomain_audit))},
                     ensure_ascii=False))


if __name__ == "__main__":
    main()
