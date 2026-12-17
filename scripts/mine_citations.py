#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Zotero Graph Links: library scan + bulk citation mining.

Two subcommands:

  scan  Classify top-level Zotero items into academic literature/books vs. other
        material (reports, patents, web pages, attachments, ...), and write a
        machine-readable report + CSV list.

  mine  For every academic item (journalArticle / preprint / conferencePaper /
        thesis / book / bookSection), resolve it on OpenAlex, fetch references
        and citing works, compute local-library match fields, and merge the
        resulting entries into the plugin's relations store
        (<profile>/zotero-graph-relations.json, schema v2).

Design notes:
  - The Zotero database is opened read-only (mode=ro); nothing in zotero.sqlite
    is ever written. The plugin's relations JSON is written atomically.
  - All network responses are cached in a local SQLite cache so an interrupted
    or budget-limited run resumes without paying for the same request twice.
  - OpenAlex without an API key has a small daily request budget on a shared IP;
    the miner stops cleanly when the budget is exhausted and records progress.
  - Local matching replicates modules/identity.js (DOI -> external IDs -> fuzzy
    title with the same pruning, thresholds and conflict handling).
"""
from __future__ import annotations

import argparse
import configparser
import concurrent.futures
import csv
import hashlib
import json
import os
import re
import sqlite3
import sys
import threading
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter, defaultdict
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_CACHE = REPO_ROOT / "build" / "mine-cache" / "cache.sqlite"
DEFAULT_SCAN_JSON = REPO_ROOT / "build" / "library-scan.json"
DEFAULT_SCAN_CSV = REPO_ROOT / "build" / "library-scan.csv"
DEFAULT_REPORT = REPO_ROOT / "build" / "mine-report.json"

# 学术文献与书籍：排除 report / patent / webpage / document / manuscript / attachment ...
ACADEMIC_TYPES = (
    "journalArticle",
    "preprint",
    "conferencePaper",
    "thesis",
    "book",
    "bookSection",
)

# 排除类型的中文说明（仅用于扫描报告展示）
EXCLUDED_GROUPS = {
    "report": "研报/报告",
    "patent": "专利",
    "webpage": "网页",
    "document": "文档/白皮书/指南",
    "manuscript": "手稿/手册",
    "blogPost": "博客",
    "attachment": "独立附件",
    "presentation": "演示",
    "newspaperArticle": "报纸文章",
    "interview": "访谈",
    "hearing": "听证",
    "email": "邮件",
    "dataset": "数据集",
    "computerProgram": "软件",
    "note": "笔记",
    "annotation": "批注",
}

OPENALEX_BASE = "https://api.openalex.org/"
WORK_SELECT = (
    "id,doi,display_name,publication_year,authorships,primary_location,"
    "cited_by_count,referenced_works,referenced_works_count"
)
PLACEHOLDER_DOI_RE = re.compile(r"^(undefined|null|none|n/?a|nan)$", re.I)
DOI_SUBSTR_RE = re.compile(r"10\.\d{4,9}/[^\s}]+", re.I)


# --------------------------------------------------------------------------
# Profile / data directory discovery
# --------------------------------------------------------------------------

def locate_profile_dir(explicit: str | None = None) -> Path:
    if explicit:
        p = Path(explicit)
        if p.is_dir():
            return p
        raise SystemExit(f"profile 目录不存在: {p}")
    env = os.environ.get("ZOTERO_PROFILE_DIR") or os.environ.get("ZOTERO_PROFILE")
    if env and Path(env).is_dir():
        return Path(env)
    appdata = os.environ.get("APPDATA")
    root = Path(appdata) / "Zotero" / "Zotero" if appdata else Path.home() / ".zotero" / "zotero"
    ini = root / "profiles.ini"
    if ini.exists():
        parser = configparser.ConfigParser(interpolation=None)
        parser.read(str(ini), encoding="utf-8")
        for section in parser.sections():
            if not section.lower().startswith("profile"):
                continue
            raw_path = parser.get(section, "Path", fallback="")
            if not raw_path:
                continue
            candidate = (root / raw_path) if parser.get(section, "IsRelative", fallback="1") == "1" else Path(raw_path)
            if (candidate / "prefs.js").exists():
                return candidate
    profiles = root / "Profiles"
    if profiles.is_dir():
        for child in sorted(profiles.iterdir()):
            if (child / "prefs.js").exists():
                return child
    raise SystemExit("找不到 Zotero profile，请用 --profile 指定")


def locate_library_db(profile_dir: Path, explicit: str | None = None) -> Path:
    if explicit:
        p = Path(explicit)
        if p.exists():
            return p
        raise SystemExit(f"Zotero 数据库不存在: {p}")
    prefs = profile_dir / "prefs.js"
    data_dir = None
    use_data_dir = False
    if prefs.exists():
        text = prefs.read_text(encoding="utf-8", errors="ignore")
        m = re.search(r'user_pref\("extensions\.zotero\.useDataDir",\s*(true|false)\)', text)
        use_data_dir = bool(m and m.group(1) == "true")
        m = re.search(r'user_pref\("extensions\.zotero\.dataDir",\s*"((?:[^"\\]|\\.)*)"\)', text)
        if m:
            try:
                data_dir = json.loads('"' + m.group(1) + '"')
            except Exception:
                data_dir = m.group(1).replace("\\\\", "\\")
    if use_data_dir and data_dir:
        return Path(data_dir) / "zotero.sqlite"
    return Path.home() / "Zotero" / "zotero.sqlite"


# --------------------------------------------------------------------------
# Library scan (read-only)
# --------------------------------------------------------------------------

SCAN_FIELDS = (
    "title", "DOI", "date", "extra", "ISBN", "publisher",
    "publicationTitle", "proceedingsTitle", "bookTitle", "url",
)


def normalize_doi(value) -> str:
    """Same normalization as modules/identity.js#normalizeDOI."""
    if not value:
        return ""
    doi = str(value).strip().lower()
    doi = re.sub(r"^https?://(dx\.)?doi\.org/", "", doi)
    doi = re.sub(r"^doi:/s*", "", doi)
    doi = re.sub(r"\s+", "", doi)
    if not doi or PLACEHOLDER_DOI_RE.fullmatch(doi):
        return ""
    return doi


def query_doi(value, allow_raw: bool = True) -> str:
    """DOI suitable for an OpenAlex filter.

    Real libraries contain malformed values such as
    '{http://cea.ceaj.org/CN/10.3778/j.issn...}': extract the DOI substring so
    the lookup can still succeed, while local matching keeps plugin semantics.
    """
    raw = str(value or "").strip()
    if not raw:
        return ""
    m = DOI_SUBSTR_RE.search(raw)
    if m:
        return normalize_doi(m.group(0).rstrip(".,;"))
    return normalize_doi(raw) if allow_raw else ""


ARXIV_URL_RE = re.compile(
    r"arxiv\.org/(?:abs|pdf)/([a-z\-]+/\d{7}|\d{4}\.\d{4,5})(?:v\d+)?", re.I
)
ARXIV_PLAIN_RE = re.compile(
    r"(?:arxiv[:\s/]+)([a-z\-]+/\d{7}|\d{4}\.\d{4,5})(?:v\d+)?", re.I
)


def arxiv_doi_from_text(text) -> str:
    raw = str(text or "")
    if not raw or "arxiv" not in raw.lower():
        return ""
    m = ARXIV_URL_RE.search(raw) or ARXIV_PLAIN_RE.search(raw)
    if not m:
        return ""
    return normalize_doi("10.48550/arxiv." + m.group(1).lower())


def derive_query_doi(item: dict) -> tuple[str, str]:
    """Resolve an OpenAlex lookup key even when the DOI field is empty.

    Prefer the DOI field; otherwise look for a DOI or an arXiv id in url/extra
    (arXiv preprints map to DOI 10.48550/arxiv.<id> in OpenAlex). This does not
    change the plugin's local DOI index, which still uses only the DOI field.
    Returns (doi, source) with source in {'doi','url','arxiv',''}.
    """
    q = query_doi(item.get("doiRaw"))
    if q:
        return q, "doi"
    for field in ("url", "extra"):
        q = query_doi(item.get(field), allow_raw=False)
        if q:
            return q, "url"
    for field in ("url", "extra"):
        q = arxiv_doi_from_text(item.get(field))
        if q:
            return q, "arxiv"
    return "", ""


def parse_year(value) -> int | None:
    m = re.search(r"\d{4}", str(value or ""))
    return int(m.group(0)) if m else None


def read_library(db_path: Path) -> list[dict]:
    """Read all non-deleted top-level items with fields and first creator."""
    uri = "file:" + urllib.parse.quote(str(db_path).replace("\\", "/"), safe="/:") + "?mode=ro"
    con = sqlite3.connect(uri, uri=True, timeout=30)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA query_only=ON")
    try:
        c = con.cursor()
        rows = c.execute(
            """
            SELECT i.itemID, i.key, i.libraryID, it.typeName
            FROM items i JOIN itemTypesCombined it ON it.itemTypeID = i.itemTypeID
            WHERE i.itemID NOT IN (SELECT itemID FROM deletedItems)
              AND i.itemID NOT IN (SELECT itemID FROM itemNotes)
              AND NOT EXISTS (
                SELECT 1 FROM itemAttachments ia
                WHERE ia.itemID = i.itemID AND ia.parentItemID IS NOT NULL)
              AND NOT EXISTS (SELECT 1 FROM itemAnnotations ian WHERE ian.itemID = i.itemID)
            ORDER BY i.itemID
            """
        ).fetchall()
        items = {}
        order = []
        for r in rows:
            item_id = int(r["itemID"])
            items[item_id] = {
                "id": item_id,
                "key": r["key"],
                "libraryID": int(r["libraryID"]),
                "typeName": r["typeName"],
                "title": "",
                "doiRaw": "",
                "date": "",
                "extra": "",
                "isbn": "",
                "publisher": "",
                "venue": "",
                "url": "",
                "year": None,
                "firstAuthor": "",
            }
            order.append(item_id)

        placeholders = ",".join("?" for _ in SCAN_FIELDS)
        for row in c.execute(
            f"""
            SELECT d.itemID, f.fieldName, v.value
            FROM itemData d
            JOIN fieldsCombined f ON f.fieldID = d.fieldID
            JOIN itemDataValues v ON v.valueID = d.valueID
            WHERE f.fieldName IN ({placeholders})
            """,
            SCAN_FIELDS,
        ):
            item = items.get(int(row["itemID"]))
            if not item:
                continue
            name = row["fieldName"]
            value = row["value"] if row["value"] is not None else ""
            if name == "title":
                item["title"] = str(value)
            elif name == "DOI":
                item["doiRaw"] = str(value)
            elif name == "date":
                item["date"] = str(value)
            elif name == "extra":
                item["extra"] = str(value)
            elif name == "ISBN":
                item["isbn"] = str(value)
            elif name == "publisher":
                item["publisher"] = str(value)
            elif name in ("publicationTitle", "proceedingsTitle", "bookTitle"):
                if not item["venue"]:
                    item["venue"] = str(value)
            elif name == "url":
                item["url"] = str(value)

        # first creator: lowest orderIndex, then smallest creatorID
        for row in c.execute(
            """
            SELECT ic.itemID, c.lastName, c.firstName, ic.orderIndex, c.creatorID
            FROM itemCreators ic JOIN creators c ON c.creatorID = ic.creatorID
            ORDER BY ic.itemID, ic.orderIndex, c.creatorID
            """
        ):
            item = items.get(int(row["itemID"]))
            if not item or item["firstAuthor"]:
                continue
            last = str(row["lastName"] or "").strip()
            first = str(row["firstName"] or "").strip()
            item["firstAuthor"] = last.lower() or first.lower()

        out = []
        for item_id in order:
            item = items[item_id]
            item["year"] = parse_year(item["date"])
            item["doi"] = normalize_doi(item["doiRaw"])
            item["queryDoi"], item["queryDoiSource"] = derive_query_doi(item)
            item["regular"] = item["typeName"] not in ("attachment", "note", "annotation")
            out.append(item)
        return out
    finally:
        con.close()


def classify(item: dict) -> bool:
    return item["typeName"] in ACADEMIC_TYPES


def run_scan(args) -> dict:
    profile = locate_profile_dir(args.profile)
    db = locate_library_db(profile, args.db)
    items = read_library(db)

    by_type = Counter(i["typeName"] for i in items)
    academic = [i for i in items if classify(i)]
    excluded = [i for i in items if not classify(i)]

    per_type = {}
    for t in sorted(by_type):
        rows = [i for i in items if i["typeName"] == t]
        per_type[t] = {
            "count": len(rows),
            "academic": t in ACADEMIC_TYPES,
            "label": "学术文献/书籍" if t in ACADEMIC_TYPES else EXCLUDED_GROUPS.get(t, "其他"),
            "withDoiRaw": sum(1 for i in rows if i["doi"]),
            "withQueryDoi": sum(1 for i in rows if i["queryDoi"]),
            "withDoiField": sum(1 for i in rows if i["doiRaw"] and i["doi"]),
            "withYear": sum(1 for i in rows if i["year"]),
            "withIsbn": sum(1 for i in rows if i["isbn"]),
        }

    # DOI uniqueness among academic items
    by_doi = defaultdict(list)
    for i in academic:
        if i["doi"]:
            by_doi[i["doi"]].append(i)
    dup_dois = {d: rows for d, rows in by_doi.items() if len(rows) > 1}
    no_doi = [i for i in academic if not i["queryDoi"]]

    academic_by_type = Counter(i["typeName"] for i in academic)
    report = {
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "profile": str(profile),
        "libraryDb": str(db),
        "totalTopLevel": len(items),
        "academicCount": len(academic),
        "excludedCount": len(excluded),
        "academicTypes": list(ACADEMIC_TYPES),
        "academicByType": dict(academic_by_type),
        "byType": per_type,
        "distinctDoi": len(by_doi),
        "duplicateDoiGroups": [
            {
                "doi": d,
                "items": [
                    {"id": x["id"], "key": x["key"], "type": x["typeName"], "title": x["title"]}
                    for x in rows
                ],
            }
            for d, rows in sorted(dup_dois.items(), key=lambda kv: -len(kv[1]))
        ],
        "academicWithoutDoi": len(no_doi),
    }

    # CSV: every top-level item with its classification
    if args.scan_csv:
        out = Path(args.scan_csv)
        out.parent.mkdir(parents=True, exist_ok=True)
        with out.open("w", encoding="utf-8-sig", newline="") as f:
            w = csv.writer(f)
            w.writerow(["itemID", "key", "typeName", "category", "reason", "title", "year", "doi", "isbn"])
            for i in items:
                is_ac = classify(i)
                w.writerow([
                    i["id"], i["key"], i["typeName"],
                    "academic" if is_ac else "excluded",
                    "academic" if is_ac else EXCLUDED_GROUPS.get(i["typeName"], "other"),
                    i["title"], i["year"] or "", i["doi"], i["isbn"],
                ])
        report["scanCsv"] = str(out)

    if args.scan_json:
        out = Path(args.scan_json)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")

    print(f"库文件: {db}")
    print(f"profile: {profile}")
    print(f"顶层条目（不含回收站/子条目/批注）: {len(items)}")
    print("")
    print(f"纳入 学术文献与书籍: {len(academic)}（去重后 DOI {len(by_doi)} 个，无有效 DOI {len(no_doi)} 条）")
    for t in ACADEMIC_TYPES:
        if t in academic_by_type:
            info = per_type[t]
            print(f"  {t:<16} {info['count']:>5}  DOI {info['withDoiRaw']:>5}  年份 {info['withYear']:>5}")
    if dup_dois:
        print(f"  重复 DOI: {len(dup_dois)} 组 / {sum(len(v) for v in dup_dois.values())} 条")
        for d, rows in list(sorted(dup_dois.items(), key=lambda kv: -len(kv[1])))[:5]:
            print(f"    {d}: {len(rows)} 条 -> {[r['id'] for r in rows]}")
    print("")
    print(f"排除（研报/专利等）: {len(excluded)}")
    for t in sorted(by_type, key=lambda x: -by_type[x]):
        if t in ACADEMIC_TYPES:
            continue
        info = per_type[t]
        print(f"  {t:<16} {info['count']:>5}  {info['label']}")
    print("")
    if args.scan_json:
        print(f"分类报告: {args.scan_json}")
    if args.scan_csv:
        print(f"条目分类清单: {args.scan_csv}")
    return report


# --------------------------------------------------------------------------
# Local index & matching (mirror of modules/identity.js)
# --------------------------------------------------------------------------

def normalize_title(title) -> str:
    if not title:
        return ""
    s = unicodedata.normalize("NFKC", str(title)).lower()
    s = re.sub(r"[\W_]+", " ", s, flags=re.UNICODE)
    return re.sub(r"\s+", " ", s).strip()


def bigrams(text: str) -> list[str]:
    return [text[i:i + 2] for i in range(len(text) - 1)]


def dice(a: str, b: str) -> float:
    a = normalize_title(a)
    b = normalize_title(b)
    if not a or not b:
        return 0.0
    if a == b:
        return 1.0
    ba = Counter(bigrams(a))
    total = len(bigrams(a)) + len(bigrams(b))
    shared = 0
    for g in bigrams(b):
        n = ba.get(g, 0)
        if n > 0:
            shared += 1
            ba[g] = n - 1
    return (2.0 * shared) / max(1, total)


def parse_extra(extra) -> dict:
    out = {"s2": [], "openAlex": [], "pmid": [], "arxiv": []}
    if not extra:
        return out
    text = str(extra)
    patterns = (
        ("s2", re.compile(r"semantic\s*scholar\s*id\s*:\s*(?:https?://www\.semanticscholar\.org/paper/)?([a-z0-9]+)", re.I)),
        ("openAlex", re.compile(r"openalex\s*:\s*(w\d+)", re.I)),
        ("pmid", re.compile(r"pmid\s*:\s*(\d+)", re.I)),
        ("arxiv", re.compile(r"arxiv\s*:\s*([a-z0-9./-]+)", re.I)),
    )
    for key, rx in patterns:
        for m in rx.finditer(text):
            out[key].append(m.group(1))
    return out


def paper_first_author(paper: dict) -> str:
    authors = paper.get("authors") or []
    if not authors:
        return ""
    first = authors[0]
    name = first.get("name", "") if isinstance(first, dict) else str(first)
    parts = str(name).strip().split()
    return parts[-1].lower() if parts else ""


class LocalIndex:
    """In-memory local library index used for record.local* fields."""

    def __init__(self, items: list[dict]):
        self.by_doi = defaultdict(list)
        self.by_s2 = defaultdict(list)
        self.by_openalex = defaultdict(list)
        self.by_pmid = defaultdict(list)
        self.by_arxiv = defaultdict(list)
        self.title_entries = []
        self.by_year = defaultdict(list)
        self.by_author = defaultdict(list)
        self._cache = {}
        for item in sorted(items, key=lambda x: x["id"]):
            if not item.get("regular"):
                continue
            self._put(self.by_doi, item["doi"], item)
            extra = parse_extra(item.get("extra"))
            for v in extra["s2"]:
                self._put(self.by_s2, v, item)
            for v in extra["openAlex"]:
                self._put(self.by_openalex, v.lower(), item)
            for v in extra["pmid"]:
                self._put(self.by_pmid, v, item)
            for v in extra["arxiv"]:
                self._put(self.by_arxiv, v.lower(), item)
            norm = normalize_title(item.get("title"))
            if norm:
                entry = {
                    "item": item,
                    "norm": norm,
                    "len": len(norm),
                    "year": item.get("year") or 0,
                    "author": (item.get("firstAuthor") or "").lower(),
                    "idx": len(self.title_entries),
                }
                self.title_entries.append(entry)
                if entry["year"]:
                    self.by_year[entry["year"]].append(entry)
                if entry["author"]:
                    self.by_author[entry["author"]].append(entry)

    @staticmethod
    def _put(mapping, key, item):
        if not key:
            return
        bucket = mapping[key]
        if item not in bucket:
            bucket.append(item)

    @staticmethod
    def _pick(mapping, key, library_id):
        bucket = mapping.get(key)
        if not bucket:
            return None, 0
        chosen = bucket[0]
        if library_id is not None:
            for item in bucket:
                if item.get("libraryID") == library_id:
                    chosen = item
                    break
        return chosen, len(bucket)

    def _exact(self, item, reason, bucket_len):
        res = {"level": "matched", "item": item, "reason": reason, "score": 1}
        if bucket_len > 1:
            res["conflicts"] = bucket_len
        return res

    def match(self, paper: dict, library_id=None) -> dict:
        if not paper:
            return {"level": "missing"}
        key = (
            str(paper.get("paperId") or ""), str(paper.get("title") or ""),
            str(paper.get("year") or ""), library_id,
        )
        hit = self._cache.get(key)
        if hit is not None:
            return hit
        res = self._match_uncached(paper, library_id)
        self._cache[key] = res
        return res

    def _match_uncached(self, paper: dict, library_id) -> dict:
        ext = paper.get("externalIds") or {}
        doi = normalize_doi(ext.get("DOI"))
        if doi:
            item, n = self._pick(self.by_doi, doi, library_id)
            if item:
                return self._exact(item, "DOI", n)
        pid = str(paper.get("paperId") or "")
        if pid:
            item, n = self._pick(self.by_s2, pid, library_id)
            if item:
                return self._exact(item, "Semantic Scholar ID", n)
        oa = str(ext.get("OpenAlexID") or paper.get("paperId") or "").lower()
        if oa:
            item, n = self._pick(self.by_openalex, oa, library_id)
            if item:
                return self._exact(item, "OpenAlex ID", n)
        if ext.get("PMID"):
            item, n = self._pick(self.by_pmid, str(ext["PMID"]), library_id)
            if item:
                return self._exact(item, "PMID", n)
        if ext.get("ArXiv"):
            item, n = self._pick(self.by_arxiv, str(ext["ArXiv"]).lower(), library_id)
            if item:
                return self._exact(item, "arXiv ID", n)

        p_title = normalize_title(paper.get("title"))
        if not p_title:
            return {"level": "missing"}
        p_author = paper_first_author(paper)
        p_year = int(paper.get("year") or 0)
        p_len = len(p_title)

        # identity.js iterates a flat titleEntries list with exact pruning;
        # bucketing by year/author yields the same candidate set, much faster.
        if p_year:
            candidate_map = {}
            for y in (p_year - 1, p_year, p_year + 1):
                for e in self.by_year.get(y, ()):
                    candidate_map[e["idx"]] = e
            if p_author:
                for e in self.by_author.get(p_author, ()):
                    candidate_map[e["idx"]] = e
            if not candidate_map:
                return {"level": "missing"}
            candidates = [candidate_map[i] for i in sorted(candidate_map)]
        else:
            if not p_author:
                return {"level": "missing"}
            candidates = self.by_author.get(p_author, [])

        best = None
        for e in candidates:
            if (min(p_len, e["len"]) * 100.0) / (p_len + e["len"]) < 44:
                continue
            same_year = bool(p_year > 0 and abs((e["year"] or 0) - p_year) <= 1)
            same_author = bool(p_author and p_author == e["author"])
            if not same_year and not same_author:
                continue
            sim = dice(p_title, e["norm"])
            if sim < 0.88:
                continue
            if sim >= 0.97:
                return {"level": "matched", "item": e["item"], "reason": "title+author/year", "score": sim}
            if not best or sim > best["score"]:
                best = {"item": e["item"], "score": sim}
        if best:
            return {"level": "ambiguous", "item": best["item"], "reason": "fuzzy title", "score": best["score"]}
        return {"level": "missing"}


# --------------------------------------------------------------------------
# SQLite request cache
# --------------------------------------------------------------------------

class Cache:
    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self.con = sqlite3.connect(str(path), timeout=30)
        self.con.execute("PRAGMA journal_mode=WAL")
        self.con.execute("PRAGMA synchronous=NORMAL")
        self.con.executescript(
            """
            CREATE TABLE IF NOT EXISTS works (
              id TEXT PRIMARY KEY,
              data TEXT,
              fetched_at REAL NOT NULL
            );
            CREATE TABLE IF NOT EXISTS doi_lookup (
              doi TEXT PRIMARY KEY,
              work_id TEXT,
              checked_at REAL NOT NULL
            );
            CREATE TABLE IF NOT EXISTS citations (
              work_id TEXT PRIMARY KEY,
              data TEXT NOT NULL,
              total INTEGER NOT NULL,
              cap INTEGER NOT NULL,
              fetched_at REAL NOT NULL
            );
            CREATE TABLE IF NOT EXISTS item_state (
              item_key TEXT PRIMARY KEY,
              work_id TEXT,
              status TEXT NOT NULL,
              reason TEXT,
              updated_at REAL NOT NULL
            );
            CREATE TABLE IF NOT EXISTS title_lookup (
              qkey TEXT PRIMARY KEY,
              work_id TEXT,
              result TEXT,
              checked_at REAL NOT NULL
            );
            CREATE TABLE IF NOT EXISTS meta (
              k TEXT PRIMARY KEY,
              v TEXT
            );
            """
        )
        self.con.commit()

    def has_work(self, work_id: str) -> bool:
        row = self.con.execute("SELECT 1 FROM works WHERE id=?", (work_id,)).fetchone()
        return row is not None

    def get_work(self, work_id: str) -> dict | None:
        row = self.con.execute("SELECT data FROM works WHERE id=?", (work_id,)).fetchone()
        if not row or not row[0]:
            return None
        return json.loads(row[0])

    def put_work(self, work: dict):
        self.con.execute(
            "INSERT INTO works(id, data, fetched_at) VALUES(?,?,?) "
            "ON CONFLICT(id) DO UPDATE SET data=excluded.data, fetched_at=excluded.fetched_at",
            (work["id"], json.dumps(work, ensure_ascii=False), time.time()),
        )

    def put_missing_work(self, work_id: str):
        self.con.execute(
            "INSERT INTO works(id, data, fetched_at) VALUES(?,NULL,?) "
            "ON CONFLICT(id) DO NOTHING",
            (work_id, time.time()),
        )

    def get_doi(self, doi: str):
        row = self.con.execute("SELECT work_id FROM doi_lookup WHERE doi=?", (doi,)).fetchone()
        if row is None:
            return False, None
        return True, row[0]

    def put_doi(self, doi: str, work_id: str | None):
        self.con.execute(
            "INSERT INTO doi_lookup(doi, work_id, checked_at) VALUES(?,?,?) "
            "ON CONFLICT(doi) DO UPDATE SET work_id=excluded.work_id, checked_at=excluded.checked_at",
            (doi, work_id, time.time()),
        )

    def get_citations(self, work_id: str, cap: int):
        row = self.con.execute(
            "SELECT data, total, cap FROM citations WHERE work_id=?", (work_id,)
        ).fetchone()
        if row is None or row[2] < cap:
            return None
        return json.loads(row[0]), int(row[1])

    def put_citations(self, work_id: str, papers: list[dict], total: int, cap: int):
        self.con.execute(
            "INSERT INTO citations(work_id, data, total, cap, fetched_at) VALUES(?,?,?,?,?) "
            "ON CONFLICT(work_id) DO UPDATE SET data=excluded.data, total=excluded.total, "
            "cap=excluded.cap, fetched_at=excluded.fetched_at",
            (work_id, json.dumps(papers, ensure_ascii=False), int(total), int(cap), time.time()),
        )

    def get_item_state(self, item_key: str):
        row = self.con.execute(
            "SELECT work_id, status, reason FROM item_state WHERE item_key=?", (item_key,)
        ).fetchone()
        if row is None:
            return None
        return {"work_id": row[0], "status": row[1], "reason": row[2]}

    def put_item_state(self, item_key: str, work_id: str | None, status: str, reason: str = ""):
        self.con.execute(
            "INSERT INTO item_state(item_key, work_id, status, reason, updated_at) VALUES(?,?,?,?,?) "
            "ON CONFLICT(item_key) DO UPDATE SET work_id=excluded.work_id, status=excluded.status, "
            "reason=excluded.reason, updated_at=excluded.updated_at",
            (item_key, work_id, status, reason, time.time()),
        )

    def get_title_lookup(self, qkey: str):
        row = self.con.execute(
            "SELECT work_id, result FROM title_lookup WHERE qkey=?", (qkey,)
        ).fetchone()
        if row is None:
            return None
        return {"work_id": row[0], "result": json.loads(row[1]) if row[1] else None}

    def put_title_lookup(self, qkey: str, work_id: str | None, result: dict):
        self.con.execute(
            "INSERT INTO title_lookup(qkey, work_id, result, checked_at) VALUES(?,?,?,?) "
            "ON CONFLICT(qkey) DO UPDATE SET work_id=excluded.work_id, result=excluded.result, "
            "checked_at=excluded.checked_at",
            (qkey, work_id, json.dumps(result, ensure_ascii=False), time.time()),
        )

    def get_meta(self, key: str):
        row = self.con.execute("SELECT v FROM meta WHERE k=?", (key,)).fetchone()
        return row[0] if row else None

    def set_meta(self, key: str, value):
        self.con.execute(
            "INSERT INTO meta(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v",
            (key, str(value)),
        )

    def commit(self):
        self.con.commit()


# --------------------------------------------------------------------------
# OpenAlex client with budget awareness
# --------------------------------------------------------------------------

class BudgetExceeded(Exception):
    pass


class ApiError(Exception):
    pass


class OpenAlexClient:
    def __init__(self, api_key: str = "", email: str = "", max_requests: int | None = None,
                 timeout: int = 60, quiet: bool = False):
        self.api_key = api_key or ""
        self.email = email or ""
        self.max_requests = max_requests
        self.timeout = timeout
        self.quiet = quiet
        self.used = 0
        self.remaining = None
        self.limit = None
        self.reset_in = None
        self.lock = threading.Lock()
        self.total_downloaded = 0

    def _url(self, endpoint: str, params: dict) -> str:
        parts = []
        for k, v in params.items():
            if v is None:
                continue
            if k == "filter":
                parts.append("filter=" + urllib.parse.quote(str(v), safe=":|,()"))
            else:
                parts.append(urllib.parse.quote(str(k), safe="") + "=" + urllib.parse.quote(str(v), safe=""))
        if self.api_key:
            parts.append("api_key=" + urllib.parse.quote(self.api_key, safe=""))
        if self.email:
            parts.append("mailto=" + urllib.parse.quote(self.email, safe=""))
        return OPENALEX_BASE + endpoint + ("?" + "&".join(parts) if parts else "")

    def _consume(self):
        with self.lock:
            if self.max_requests is not None and self.used >= self.max_requests:
                raise BudgetExceeded(
                    f"达到本地请求上限 max_requests={self.max_requests}（已发 {self.used} 次）"
                )
            if self.remaining is not None and self.remaining <= 0:
                raise BudgetExceeded(self._budget_message())
            self.used += 1

    def _budget_message(self) -> str:
        reset = ""
        if self.reset_in is not None:
            mins = int(self.reset_in // 60)
            reset = f"，约 {mins // 60}h{mins % 60}m 后重置"
        return (f"OpenAlex 请求预算已用完：本次已发 {self.used} 次，服务端剩余 "
                f"{self.remaining}（每日上限 {self.limit}）{reset}")

    def _update_headers(self, headers):
        try:
            rem = headers.get("X-RateLimit-Remaining")
            lim = headers.get("X-RateLimit-Limit")
            reset = headers.get("X-RateLimit-Reset")
        except Exception:
            return
        with self.lock:
            if rem is not None:
                try:
                    val = int(rem)
                    self.remaining = val if self.remaining is None else min(self.remaining, val)
                except ValueError:
                    pass
            if lim is not None:
                try:
                    self.limit = int(lim)
                except ValueError:
                    pass
            if reset is not None:
                try:
                    self.reset_in = int(reset)
                except ValueError:
                    pass

    def request(self, endpoint: str, params: dict) -> dict:
        url = self._url(endpoint, params)
        last_err = None
        for attempt in range(4):
            self._consume()
            try:
                req = urllib.request.Request(
                    url,
                    headers={
                        "User-Agent": f"zotero-graph-miner/1.0 (mailto:{self.email or 'noreply@example.com'})",
                        "Accept": "application/json",
                    },
                )
                with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                    body = resp.read()
                    self._update_headers(resp.headers)
                    with self.lock:
                        self.total_downloaded += len(body)
                    try:
                        return json.loads(body)
                    except json.JSONDecodeError as e:
                        raise ApiError(f"OpenAlex 返回非 JSON: {body[:160]!r}") from e
            except urllib.error.HTTPError as e:
                self._update_headers(e.headers)
                body = e.read()[:300]
                if e.code == 429:
                    if self.remaining is not None and self.remaining <= 0:
                        raise BudgetExceeded(self._budget_message())
                    if attempt == 3:
                        raise BudgetExceeded("OpenAlex 429 限流（重试 3 次仍失败）")
                    time.sleep(2 * (attempt + 1))
                    continue
                if e.code >= 500 and attempt < 3:
                    time.sleep(1.5 * (attempt + 1))
                    last_err = f"HTTP {e.code}: {body[:200]!r}"
                    continue
                raise ApiError(f"OpenAlex HTTP {e.code}: {body[:240]!r}")
            except (urllib.error.URLError, TimeoutError, OSError) as e:
                last_err = str(e)
                if attempt == 3:
                    raise ApiError(f"OpenAlex 网络错误: {last_err}")
                time.sleep(1.5 * (attempt + 1))
        raise ApiError(f"OpenAlex 请求失败: {last_err}")

    def works(self, params: dict) -> dict:
        p = dict(params)
        p.setdefault("select", WORK_SELECT)
        return self.request("works", p)


# --------------------------------------------------------------------------
# OpenAlex record normalization / helpers
# --------------------------------------------------------------------------

def short_id(value) -> str:
    return str(value or "").split("/")[-1].strip()


def bare_doi(value) -> str:
    return normalize_doi(value)


def normalize_work(w: dict) -> dict:
    wid = short_id(w.get("id"))
    ids = w.get("ids") or {}
    doi = normalize_doi(w.get("doi") or ids.get("doi"))
    authors = []
    for a in (w.get("authorships") or [])[:8]:
        name = str((((a or {}).get("author") or {}).get("display_name")) or "").strip()
        if name:
            authors.append(name)
    loc = w.get("primary_location") or {}
    venue = str(((loc.get("source") or {}).get("display_name")) or "")
    title = str(w.get("display_name") or w.get("title") or "(untitled)")
    year = w.get("publication_year")
    year = int(year) if year else None
    refs = []
    seen = set()
    for x in (w.get("referenced_works") or []):
        sid = short_id(x)
        if sid and sid not in seen:
            seen.add(sid)
            refs.append(sid)
    refs_count = int(w.get("referenced_works_count") or 0)
    return {
        "id": wid,
        "doi": doi,
        "title": title,
        "year": year,
        "authors": authors,
        "venue": venue,
        "citationCount": int(w.get("cited_by_count") or 0),
        "url": str(w.get("id") or ""),
        "refs": refs,
        "refsCount": max(refs_count, len(refs)),
    }


def work_to_paper(work: dict, relation: str | None = None) -> dict:
    """Shape consumed by LocalIndex.match (mirrors OpenAlex.normalize output)."""
    return {
        "paperId": work["id"],
        "externalIds": {"DOI": work.get("doi") or "", "OpenAlexID": work["id"]},
        "title": work.get("title") or "(untitled)",
        "year": work.get("year"),
        "authors": [{"name": n} for n in (work.get("authors") or [])],
        "venue": work.get("venue") or "",
        "citationCount": work.get("citationCount") or 0,
        "url": work.get("url") or "",
        "relation": relation,
    }


def paper_meta(work: dict) -> dict:
    """Metadata stored in relations.json#papers[paperId]."""
    return {
        "title": work.get("title") or "(untitled)",
        "year": work.get("year"),
        "authors": list(work.get("authors") or []),
        "venue": work.get("venue") or "",
        "doi": work.get("doi") or "",
        "citationCount": int(work.get("citationCount") or 0),
        "url": work.get("url") or "",
    }


def record_for(paper: dict, kind: str, index: LocalIndex, library_id: int, papers_acc: dict) -> dict:
    """Build a compact v2 record; mirrors relations.js#toRecord."""
    is_ref = kind == "reference"
    rec = {
        "type": "reference" if is_ref else "citation",
        "relation": "cites" if is_ref else "citedBy",
        "direction": "out" if is_ref else "in",
        "label": "本文引用" if is_ref else "引用本文",
        "paperId": str(paper.get("paperId") or ""),
    }
    hit = index.match(paper, library_id)
    level = hit.get("level") or "missing"
    item = hit.get("item") if isinstance(hit.get("item"), dict) else None
    rec["localLevel"] = level
    rec["localItemID"] = item["id"] if item else None
    rec["localLibraryID"] = item["libraryID"] if item else None
    rec["localConflicts"] = int(hit.get("conflicts") or 0) if (hit.get("conflicts") or 0) > 1 else 0
    rec["localReason"] = hit.get("reason") or ""
    papers_acc[rec["paperId"]] = paper_meta_from_paper(paper)
    return rec


def paper_meta_from_paper(paper: dict) -> dict:
    return {
        "title": paper.get("title") or "(untitled)",
        "year": paper.get("year"),
        "authors": [str((a or {}).get("name") or "") for a in (paper.get("authors") or []) if (a or {}).get("name")],
        "venue": paper.get("venue") or "",
        "doi": (paper.get("externalIds") or {}).get("DOI") or "",
        "citationCount": int(paper.get("citationCount") or 0),
        "url": paper.get("url") or "",
    }


# --------------------------------------------------------------------------
# Relations store (schema v2)
# --------------------------------------------------------------------------

class RelationsStore:
    def __init__(self, path: Path):
        self.path = path
        self.loaded = False
        self.backup_done = False
        self.data = {"version": 2, "papers": {}, "items": {}, "removed": {}}
        self.dirty_keys = set()
        self.dirty_papers = set()

    def load(self):
        if self.loaded:
            return
        if not self.path.exists():
            self.loaded = True
            return
        text = self.path.read_text(encoding="utf-8")
        parsed = json.loads(text) if text.strip() else {}
        if not isinstance(parsed, dict):
            raise SystemExit(f"relations 文件格式异常: {self.path}")
        version = int(parsed.get("version") or 1)
        if version < 2 or not isinstance(parsed.get("papers"), dict):
            raise SystemExit(
                "现有 relations 文件不是 v2 格式。请先启动一次 Zotero 插件完成 v1→v2 迁移，"
                "再运行本脚本（脚本只追加 v2 条目，不会自动迁移旧文件）。"
            )
        self.data = {
            "version": 2,
            "papers": parsed.get("papers") or {},
            "items": parsed.get("items") or {},
            "removed": parsed.get("removed") or {},
        }
        self.loaded = True

    def add_entry(self, key: str, entry: dict, papers_acc: dict):
        self.data["items"][key] = entry
        if key in self.data["removed"]:
            del self.data["removed"][key]
        for pid, meta in papers_acc.items():
            if pid:
                self.data["papers"][pid] = meta
                self.dirty_papers.add(pid)
        self.dirty_keys.add(key)

    def save(self):
        if not self.dirty_keys:
            return False
        self.path.parent.mkdir(parents=True, exist_ok=True)
        raw_bytes = self.path.read_bytes() if self.path.exists() else None
        if raw_bytes and not self.backup_done:
            backup = self.path.with_name(self.path.name + ".mine.bak")
            if not backup.exists():
                backup.write_bytes(raw_bytes)
            self.backup_done = True
        # Zotero 可能同时在跑，插件每次写盘前会读盘合并；这里同样先合并磁盘上
        # 比本次运行更新的条目，避免把用户刚在界面里写入的记录覆盖掉。
        if raw_bytes:
            try:
                disk = json.loads(raw_bytes.decode("utf-8"))
                if isinstance(disk, dict) and int(disk.get("version") or 0) >= 2:
                    disk_items = disk.get("items") or {}
                    out_items = dict(disk_items)
                    for key, entry in self.data["items"].items():
                        cur = out_items.get(key)
                        if key in self.dirty_keys or not cur or (entry.get("updatedAt") or 0) >= (cur.get("updatedAt") or 0):
                            out_items[key] = entry
                    self.data["items"] = out_items
                    disk_papers = disk.get("papers") or {}
                    merged_papers = dict(disk_papers)
                    for pid in self.dirty_papers:
                        if pid in self.data["papers"]:
                            merged_papers[pid] = self.data["papers"][pid]
                    # keep papers that were loaded at start but not on disk (rare)
                    for pid, meta in self.data["papers"].items():
                        merged_papers.setdefault(pid, meta)
                    self.data["papers"] = merged_papers
                    removed = dict(disk.get("removed") or {})
                    for key, ts in (self.data.get("removed") or {}).items():
                        if key not in removed or ts > removed[key]:
                            removed[key] = ts
                    for key in self.dirty_keys:
                        removed.pop(key, None)
                    self.data["removed"] = removed
            except Exception:
                pass
        tmp = self.path.with_name(self.path.name + ".mine.tmp")
        payload = json.dumps(self.data, ensure_ascii=False, separators=(",", ":"))
        tmp.write_text(payload, encoding="utf-8")
        os.replace(tmp, self.path)
        try:
            log = self.path.with_name("zotero-graph-relations.log")
            row = f"{time.strftime('%Y-%m-%dT%H:%M:%S')} mine ok items={len(self.data['items'])} papers={len(self.data['papers'])}\n"
            with log.open("a", encoding="utf-8") as f:
                f.write(row)
        except Exception:
            pass
        self.dirty_keys.clear()
        return True


# --------------------------------------------------------------------------
# Mining
# --------------------------------------------------------------------------

def item_rel_key(item: dict) -> str:
    return f"{item['libraryID']}-{item['key']}"


def title_qkey(title: str, year) -> str:
    return hashlib.sha1((normalize_title(title) + "|" + str(year or "")).encode("utf-8")).hexdigest()


class Miner:
    def __init__(self, args):
        self.args = args
        self.profile = locate_profile_dir(args.profile)
        self.db = locate_library_db(self.profile, args.db)
        self.relations_path = Path(args.relations) if args.relations else self.profile / "zotero-graph-relations.json"
        self.cache = Cache(Path(args.cache))
        self.client = OpenAlexClient(
            api_key=args.api_key or os.environ.get("OPENALEX_API_KEY", ""),
            email=args.email or os.environ.get("OPENALEX_EMAIL", ""),
            max_requests=args.max_requests,
            quiet=args.quiet,
        )
        self.items = read_library(self.db)
        self.index = LocalIndex(self.items)
        self.store = RelationsStore(self.relations_path)
        self.workers = max(1, args.workers)
        self.stats = {
            "requestsUsed": 0,
            "writtenEntries": 0,
            "writtenRecords": 0,
            "budgetExhausted": False,
            "budgetMessage": "",
            "startedAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        }
        self.stop = False

    # ---- helpers --------------------------------------------------------

    def academic_pending(self) -> list[dict]:
        self.store.load()
        existing = self.store.data["items"]
        removed = self.store.data["removed"]
        out = []
        for item in self.items:
            if not classify(item):
                continue
            key = item_rel_key(item)
            if key in existing and not self.args.refresh:
                continue
            if key in removed and not self.args.refresh:
                # 被用户移除过的条目默认不自动复活
                continue
            out.append(item)
        if self.args.only_doi:
            out = [i for i in out if i["queryDoi"]]
        if self.args.types:
            allowed = set(t.strip() for t in self.args.types.split(",") if t.strip())
            out = [i for i in out if i["typeName"] in allowed]
        if self.args.keys:
            wanted = set(k.strip() for k in self.args.keys.split(",") if k.strip())
            out = [i for i in out if i["key"] in wanted]
        if self.args.limit:
            out = out[: self.args.limit]
        # DOI items first (cheaper and much higher hit rate), then no-DOI
        out.sort(key=lambda i: (0 if i["queryDoi"] else 1, i["id"]))
        return out

    def log(self, msg: str):
        if not self.args.quiet:
            print(msg, flush=True)

    def _request_parallel(self, tasks):
        """tasks: list of (fn -> dict). Returns list of (task, result|None, exc)."""
        results = []
        if self.workers <= 1 or len(tasks) <= 1:
            for fn in tasks:
                try:
                    results.append((None, fn(), None))
                except Exception as e:
                    results.append((None, None, e))
            return results
        with concurrent.futures.ThreadPoolExecutor(max_workers=self.workers) as ex:
            futures = {ex.submit(fn): None for fn in tasks}
            for fut in concurrent.futures.as_completed(futures):
                try:
                    results.append((None, fut.result(), None))
                except Exception as e:
                    results.append((None, None, e))
        return results

    def store_work(self, work: dict):
        self.cache.put_work(work)

    # ---- step 1: DOI resolution ----------------------------------------

    def resolve_dois(self, items: list[dict], resolve_only: bool = False):
        """Batch-resolve all pending items' DOIs (50 per request, cached)."""
        by_doi = defaultdict(list)
        for it in items:
            if it["queryDoi"]:
                by_doi[it["queryDoi"]].append(it)
        missing = [d for d in by_doi if not self.cache.get_doi(d)[0]]
        if not missing:
            return
        chunks = [missing[i:i + 50] for i in range(0, len(missing), 50)]
        self.log(f"解析 DOI：待查 {len(missing)} 个（{len(chunks)} 次批量请求）")
        for ci, chunk in enumerate(chunks):
            if self.stop:
                break
            flt = "doi:" + "|".join(chunk)
            try:
                data = self.client.works({"filter": flt, "per-page": 50})
            except BudgetExceeded as e:
                self.stats["budgetExhausted"] = True
                self.stats["budgetMessage"] = str(e)
                self.log("  " + str(e))
                self.stop = True
                break
            except ApiError as e:
                self.log(f"  DOI 批次失败: {e}")
                continue
            found = defaultdict(list)
            for w in data.get("results") or []:
                work = normalize_work(w)
                if not work["id"]:
                    continue
                self.store_work(work)
                found[work["doi"]].append(work["id"])
            for doi in chunk:
                ids = found.get(doi) or []
                self.cache.put_doi(doi, ids[0] if ids else None)
            self.cache.commit()
            if (ci + 1) % 10 == 0 or ci + 1 == len(chunks):
                self.log(f"  DOI 批次 {ci + 1}/{len(chunks)}  已发请求 {self.client.used}"
                         + (f"  服务端剩余 {self.client.remaining}" if self.client.remaining is not None else ""))

    def print_plan(self, items: list[dict]):
        resolved = 0
        unresolved = 0
        total_refs = 0
        kept_refs = 0
        total_cits = 0
        kept_cits = 0
        unique_refs = set()
        for it in items:
            if it["queryDoi"]:
                checked, wid = self.cache.get_doi(it["queryDoi"])
                work = self.cache.get_work(wid) if wid else None
            else:
                st = self.cache.get_item_state(item_rel_key(it))
                work = self.cache.get_work(st["work_id"]) if st and st.get("work_id") else None
            if not work:
                unresolved += 1
                continue
            resolved += 1
            refs = work.get("refs") or []
            total_refs += work.get("refsCount") or len(refs)
            kept = refs[: self.args.max_refs]
            kept_refs += len(kept)
            unique_refs.update(kept)
            cits = work.get("citationCount") or 0
            total_cits += cits
            kept_cits += min(cits, self.args.max_citations)
        missing_ref_meta = sum(1 for rid in unique_refs if not self.cache.has_work(rid))
        est_cit_req = sum(1 for it in items if self._work_of(it) and (self._work_of(it).get("citationCount") or 0) > 0)
        print("")
        print(f"待处理学术条目: {len(items)}（已解析 {resolved}，未解析 {unresolved}）")
        print(f"参考文献: 合计 {total_refs}，按上限保留 {kept_refs}，去重后需补元数据 {missing_ref_meta} 篇"
              f"（约 {((missing_ref_meta + 99) // 100)} 次批量请求）")
        print(f"施引文献: 合计 {total_cits}，按上限保留 {kept_cits}（约 {est_cit_req} 次请求）")
        print(f"本轮已发请求: {self.client.used}"
              + (f"，服务端剩余 {self.client.remaining}/{self.client.limit}" if self.client.remaining is not None else ""))

    def _work_of(self, item: dict):
        if item["queryDoi"]:
            checked, wid = self.cache.get_doi(item["queryDoi"])
            return self.cache.get_work(wid) if wid else None
        st = self.cache.get_item_state(item_rel_key(item))
        return self.cache.get_work(st["work_id"]) if st and st.get("work_id") else None

    # ---- step 2: title search for no-DOI items -------------------------

    def _title_eval(self, item: dict, work: dict) -> dict:
        sim = dice(normalize_title(item["title"]), normalize_title(work["title"]))
        both_years = bool(item.get("year") and work.get("year"))
        year_diff = abs(item["year"] - work["year"]) if both_years else None
        year_ok = (not both_years) or year_diff <= 1
        exact_year = bool(both_years and year_diff == 0)
        work_author = paper_first_author({"authors": [{"name": n} for n in work.get("authors") or []]})
        item_author = (item.get("firstAuthor") or "").lower()
        author_known = bool(item_author and work_author)
        author_ok = author_known and item_author == work_author
        author_mismatch = author_known and not author_ok
        score = sim
        if author_ok:
            score += 0.05
        if author_mismatch:
            score -= 0.20
        if exact_year:
            score += 0.03
        elif year_ok and both_years:
            score += 0.01
        return {
            "work": work, "sim": sim, "score": score,
            "year_ok": year_ok, "exact_year": exact_year, "both_years": both_years,
            "author_ok": author_ok, "author_mismatch": author_mismatch,
        }

    def _accept_title_match(self, item: dict, evals: list[dict]):
        """Pick a title-search candidate conservatively.

        Returns (work|None, info). Rejects author conflicts and generic-title
        ambiguity instead of silently binding an unrelated book/paper.
        """
        if not evals:
            return None, {"reason": "no OpenAlex result"}
        ordered = sorted(evals, key=lambda e: -e["score"])
        top = ordered[0]
        reason_reject = ""
        if top["sim"] < 0.90 or not top["year_ok"]:
            reason_reject = "title/year mismatch"
        elif top["author_mismatch"]:
            # 作者明确对不上：仅接受标题完全一致且年份完全相同的极端情况
            if not (top["sim"] >= 0.995 and top["exact_year"]):
                reason_reject = "author mismatch"
        elif top["sim"] < 0.97 and not top["author_ok"]:
            reason_reject = "title similarity below 0.97"
        if not reason_reject and not top["author_ok"]:
            # 无作者佐证时，多个高相似候选且没有精确年份锚点 → 视为歧义
            rivals = [
                e for e in ordered[1:]
                if e["sim"] >= 0.95 and e["year_ok"] and not e["author_mismatch"]
            ]
            if rivals and not top["exact_year"] and max(e["sim"] for e in rivals) >= top["sim"] - 0.01:
                reason_reject = "ambiguous title candidates"
        if reason_reject:
            return None, {"reason": reason_reject, "sim": round(top["sim"], 4)}
        reason = "title+author/year" if top["author_ok"] else "title"
        return top["work"], {"reason": reason, "sim": round(top["sim"], 4)}

    def resolve_title_item(self, item: dict) -> dict | None:
        """Search OpenAlex by title for one no-DOI item (cached)."""
        key = item_rel_key(item)
        st = self.cache.get_item_state(key)
        if st:
            if st["status"] == "resolved" and st.get("work_id"):
                return self.cache.get_work(st["work_id"])
            if st["status"] == "unresolved":
                if not self.args.retry_unresolved:
                    return None
        qkey = title_qkey(item["title"], item.get("year"))
        cached = self.cache.get_title_lookup(qkey)
        if cached is not None:
            wid = cached.get("work_id")
            if wid and self.cache.has_work(wid):
                self.cache.put_item_state(key, wid, "resolved", "title")
                self.cache.commit()
                return self.cache.get_work(wid)
            # cached rejection (no extra request)
            if not self.args.retry_unresolved:
                self.cache.put_item_state(key, None, "unresolved", "title search rejected")
                self.cache.commit()
                return None
        if self.args.dry_run:
            return None
        if not item["title"].strip():
            self.cache.put_item_state(key, None, "unresolved", "no title")
            self.cache.commit()
            return None
        try:
            data = self.client.works({"search": item["title"], "per-page": 5})
        except BudgetExceeded as e:
            self.stats["budgetExhausted"] = True
            self.stats["budgetMessage"] = str(e)
            self.stop = True
            return None
        except ApiError as e:
            self.cache.put_item_state(key, None, "unresolved", f"search error: {e}")
            self.cache.commit()
            return None
        works = []
        for w in data.get("results") or []:
            wk = normalize_work(w)
            if wk["id"]:
                works.append(wk)
        evals = [self._title_eval(item, wk) for wk in works]
        chosen, decision = self._accept_title_match(item, evals)
        candidates = [
            {
                "id": e["work"]["id"], "title": e["work"]["title"], "year": e["work"]["year"],
                "sim": round(e["sim"], 4), "author_ok": e["author_ok"],
                "author_mismatch": e["author_mismatch"],
            }
            for e in sorted(evals, key=lambda e: -e["score"])[:5]
        ]
        if chosen:
            self.store_work(chosen)
            self.cache.put_title_lookup(qkey, chosen["id"], {
                "accepted": True, "sim": decision["sim"], "reason": decision["reason"],
                "candidates": candidates,
            })
            self.cache.put_item_state(key, chosen["id"], "resolved", decision["reason"])
            self.cache.commit()
            return chosen
        reason = decision.get("reason") or "title rejected"
        self.cache.put_title_lookup(qkey, None, {
            "accepted": False, "reason": reason, "candidates": candidates,
        })
        self.cache.put_item_state(key, None, "unresolved", reason)
        self.cache.commit()
        return None

    # ---- step 3: citations metadata ------------------------------------

    def fetch_citations_data(self, work: dict):
        """Network-only worker for one seed's citing works.

        Returns (papers, total). Cache writes happen on the main thread so a
        single sqlite connection is never shared across threads.
        """
        wid = work["id"]
        cap = self.args.max_citations
        papers = []
        total = 0
        cursor = "*"
        while len(papers) < cap:
            per_page = min(200, cap - len(papers))
            data = self.client.works({
                "filter": "cites:" + wid,
                "per-page": per_page,
                "cursor": cursor,
            })
            meta = data.get("meta") or {}
            total = int(meta.get("count") or 0)
            rows = data.get("results") or []
            for w in rows:
                wk = normalize_work(w)
                if wk["id"] and wk["id"] != wid:
                    papers.append(work_to_paper(wk, "citation"))
            cursor = meta.get("next_cursor")
            if not rows or not cursor or len(papers) >= cap:
                break
        return papers[:cap], (total if total else len(papers))

    # ---- step 4: references metadata -----------------------------------

    def ensure_works_meta(self, ids: list[str], workers: int = 4) -> bool:
        """Make sure metadata rows exist for all ids. True if all known."""
        missing = [wid for wid in dict.fromkeys(ids) if wid and not self.cache.has_work(wid)]
        if not missing:
            return True
        # OpenAlex openalex_id OR filter allows up to 100 values per request.
        chunks = [missing[i:i + 100] for i in range(0, len(missing), 100)]
        tasks = []
        for chunk in chunks:
            flt = "openalex_id:" + "|".join(chunk)
            tasks.append((chunk, (lambda f=flt: self.client.works({"filter": f, "per-page": 100}))))
        if self.workers <= 1:
            for chunk, fn in tasks:
                try:
                    data = fn()
                except BudgetExceeded as e:
                    self.stats["budgetExhausted"] = True
                    self.stats["budgetMessage"] = str(e)
                    self.stop = True
                    return False
                except ApiError as e:
                    self.log(f"  参考文献元数据批次失败: {e}")
                    continue
                self._apply_works_chunk(chunk, data)
        else:
            with concurrent.futures.ThreadPoolExecutor(max_workers=min(workers, self.workers)) as ex:
                futs = {ex.submit(fn): chunk for chunk, fn in tasks}
                for fut in concurrent.futures.as_completed(futs):
                    chunk = futs[fut]
                    try:
                        data = fut.result()
                    except BudgetExceeded as e:
                        self.stats["budgetExhausted"] = True
                        self.stats["budgetMessage"] = str(e)
                        self.stop = True
                        continue
                    except ApiError as e:
                        self.log(f"  参考文献元数据批次失败: {e}")
                        continue
                    self._apply_works_chunk(chunk, data)
        self.cache.commit()
        return all(self.cache.has_work(wid) for wid in ids if wid)

    def _apply_works_chunk(self, requested: list[str], data: dict):
        found = set()
        for w in data.get("results") or []:
            wk = normalize_work(w)
            if not wk["id"]:
                continue
            found.add(wk["id"])
            self.store_work(wk)
        for wid in requested:
            if wid not in found:
                self.cache.put_missing_work(wid)

    # ---- step 5: build entry -------------------------------------------

    def build_entry(self, item: dict, work: dict) -> tuple[dict, dict, int]:
        """Returns (entry, papers_acc, record_count)."""
        max_refs = self.args.max_refs
        max_cits = self.args.max_citations
        refs = list(work.get("refs") or [])
        ref_ids = [r for r in refs[:max_refs] if r != work["id"]]
        cit_data = self.cache.get_citations(work["id"], max_cits) if max_cits > 0 else ([], 0)
        cit_papers, cit_total = cit_data if cit_data is not None else ([], 0)

        papers_acc = {}
        records = []
        ref_record_ids = set()
        ref_meta_missing = 0
        for rid in ref_ids:
            ref_work = self.cache.get_work(rid)
            if not ref_work:
                ref_meta_missing += 1
                continue
            paper = work_to_paper(ref_work, "reference")
            rec = record_for(paper, "reference", self.index, item["libraryID"], papers_acc)
            ref_record_ids.add(rid)
            records.append(rec)
        cit_records = []
        for paper in cit_papers:
            if paper.get("paperId") == work["id"]:
                continue
            rec = record_for(paper, "citation", self.index, item["libraryID"], papers_acc)
            if rec["paperId"] in ref_record_ids:
                rec["mutual"] = True
            cit_records.append(rec)
        records.extend(cit_records)

        total_refs = max(work.get("refsCount") or 0, len(refs))
        total_cits = max(cit_total, len(cit_papers))
        kept_refs = len(ref_record_ids)
        kept_cits = len(cit_records)
        truncated_refs = max(0, total_refs - kept_refs)
        truncated_cits = max(0, total_cits - kept_cits)
        limit = max(max_refs, max_cits)
        seed_item = next((x for x in self.items if x["id"] == item["id"]), None)
        entry = {
            "updatedAt": int(time.time() * 1000),
            "provider": "openalex",
            "seed": {
                "paperId": work["id"],
                "title": work.get("title") or (seed_item["title"] if seed_item else ""),
                "doi": work.get("doi") or "",
                "year": work.get("year"),
            },
            "counts": {"references": kept_refs, "citations": kept_cits},
            "totals": {"references": total_refs, "citations": total_cits},
            "truncated": {
                "references": truncated_refs,
                "citations": truncated_cits,
                "total": truncated_refs + truncated_cits,
                "limit": limit,
                "limits": {"references": max_refs, "citations": max_cits},
            },
            "records": records,
        }
        return entry, papers_acc, len(records)

    # ---- main loop ------------------------------------------------------

    def run(self) -> dict:
        pending = self.academic_pending()
        if not pending:
            print("没有待处理的学术条目（均已存在于 relations 存储中）。如需重抓请加 --refresh。")
            return self.stats
        # 1) DOI resolution (cheap, batched)
        if not self.args.dry_run:
            self.resolve_dois(pending)
        self.print_plan(pending)
        if self.args.resolve_only or self.args.dry_run:
            self._finish_report(pending)
            return self.stats

        if self.stop:
            self._finish_report(pending)
            return self.stats

        batch_size = max(1, self.args.batch_size)
        # Process DOI items first, then no-DOI items. Derived DOIs (url/arXiv)
        # that OpenAlex does not know fall back to title search.
        doi_items = []
        nodoi_items = []
        for it in pending:
            if it["queryDoi"]:
                checked, wid = self.cache.get_doi(it["queryDoi"])
                if checked and wid:
                    doi_items.append(it)
                    continue
                if checked and not wid and it.get("queryDoiSource") == "doi":
                    self.cache.put_item_state(item_rel_key(it), None, "unresolved", "DOI not in OpenAlex")
                    continue
                if not checked:
                    # resolution was interrupted by budget; leave for next run
                    continue
            nodoi_items.append(it)
        self.cache.commit()
        for group_name, group in (("DOI", doi_items), ("no-DOI", nodoi_items)):
            self.args.no_doi_group = (group_name == "no-DOI")
            processed_in_group = 0
            for start in range(0, len(group), batch_size):
                if self.stop:
                    break
                batch = group[start:start + batch_size]
                # ensure resolved works for this batch
                resolved = []
                for it in batch:
                    if it["queryDoi"] and not self.args.no_doi_group:
                        checked, wid = self.cache.get_doi(it["queryDoi"])
                        if not checked:
                            continue  # DOI resolution was cut off by budget
                        if not wid:
                            self.cache.put_item_state(item_rel_key(it), None, "unresolved", "DOI not in OpenAlex")
                            continue
                        work = self.cache.get_work(wid)
                        if work:
                            resolved.append((it, work))
                        else:
                            self.cache.put_item_state(item_rel_key(it), None, "unresolved", "work metadata missing")
                    else:
                        st = self.cache.get_item_state(item_rel_key(it))
                        if st and st["status"] == "unresolved" and not self.args.retry_unresolved:
                            continue
                        work = self.resolve_title_item(it)
                        if work:
                            resolved.append((it, work))
                        if self.stop:
                            break
                self.cache.commit()
                if not resolved:
                    continue

                # B) citations (parallel network, cache writes on main thread)
                if self.args.max_citations > 0:
                    need_cit = []
                    for it, work in resolved:
                        if self.cache.get_citations(work["id"], self.args.max_citations) is not None:
                            continue
                        if (work.get("citationCount") or 0) <= 0:
                            self.cache.put_citations(work["id"], [], 0, self.args.max_citations)
                            continue
                        need_cit.append(work)
                    self.cache.commit()
                    if need_cit and not self.stop:
                        futs = {}
                        with concurrent.futures.ThreadPoolExecutor(max_workers=self.workers) as ex:
                            for w in need_cit:
                                futs[ex.submit(self.fetch_citations_data, w)] = w
                            for fut in concurrent.futures.as_completed(futs):
                                w = futs[fut]
                                try:
                                    papers, total = fut.result()
                                except BudgetExceeded as e:
                                    self.stats["budgetExhausted"] = True
                                    self.stats["budgetMessage"] = str(e)
                                    self.stop = True
                                except Exception as e:
                                    self.log(f"  施引拉取失败 {w['id']}: {e}")
                                else:
                                    self.cache.put_citations(w["id"], papers, total, self.args.max_citations)
                        self.cache.commit()

                # C) references metadata for ready items
                ready = []
                for it, work in resolved:
                    if self.args.max_citations > 0 and self.cache.get_citations(work["id"], self.args.max_citations) is None:
                        continue
                    ready.append((it, work))
                if not ready:
                    continue
                ref_ids = []
                for it, work in ready:
                    for rid in (work.get("refs") or [])[:self.args.max_refs]:
                        if rid != work["id"]:
                            ref_ids.append(rid)
                # ensure metadata (if budget stops, some remain; we still write those whose refs cached)
                if ref_ids and not self.stop:
                    self.ensure_works_meta(ref_ids)
                if self.args.batch_commit is None:
                    commit_every = 1
                else:
                    commit_every = max(1, self.args.batch_commit)
                written_batch = 0
                for it, work in ready:
                    refs_needed = [r for r in (work.get("refs") or [])[:self.args.max_refs] if r != work["id"]]
                    # only write when every kept ref is either cached or no budget left? If budget exhausted, wait for next run.
                    if refs_needed and not all(self.cache.has_work(r) for r in refs_needed):
                        if not self.stop:
                            # maybe ApiError skipped a chunk; still allow entry with missing? better skip this round
                            continue
                        else:
                            # partial metadata: skip so next run completes without rework
                            continue
                    entry, papers_acc, nrec = self.build_entry(it, work)
                    key = item_rel_key(it)
                    self.store.add_entry(key, entry, papers_acc)
                    self.cache.put_item_state(key, work["id"], "resolved", "openalex")
                    self.stats["writtenEntries"] += 1
                    self.stats["writtenRecords"] += nrec
                    processed_in_group += 1
                    written_batch += 1
                    if written_batch >= commit_every:
                        self.cache.commit()
                        self.store.save()
                        written_batch = 0
                self.cache.commit()
                self.store.save()
                if not self.args.quiet:
                    self.log(f"[{group_name}] {start + len(batch)}/{len(group)}  已写条目 {self.stats['writtenEntries']}"
                             f"  记录 {self.stats['writtenRecords']}  请求 {self.client.used}"
                             + (f"  剩余 {self.client.remaining}" if self.client.remaining is not None else ""))
        self._finish_report(pending)
        return self.stats

    def _finish_report(self, pending: list[dict]):
        self.stats["requestsUsed"] = self.client.used
        self.stats["remaining"] = self.client.remaining
        self.stats["limit"] = self.client.limit
        self.stats["resetInSeconds"] = self.client.reset_in
        self.stats["totalEntries"] = len(self.store.data["items"])
        self.stats["totalPapers"] = len(self.store.data["papers"])
        # count pending unresolved reasons
        reasons = Counter()
        resolved_pending = 0
        unresolved_pending = 0
        for it in pending:
            key = item_rel_key(it)
            if key in self.store.data["items"]:
                resolved_pending += 1
                continue
            st = self.cache.get_item_state(key)
            if st and st["status"] == "unresolved":
                unresolved_pending += 1
                reasons[st.get("reason") or "unknown"] += 1
            elif st and st["status"] == "resolved":
                resolved_pending += 1
        self.stats["pendingTotal"] = len(pending)
        self.stats["pendingWithEntry"] = resolved_pending
        self.stats["pendingUnresolved"] = unresolved_pending
        self.stats["pendingLeft"] = len(pending) - resolved_pending - unresolved_pending
        self.stats["unresolvedReasons"] = dict(reasons.most_common(12))
        self.stats["finishedAt"] = time.strftime("%Y-%m-%dT%H:%M:%S%z")
        if self.args.report:
            out = Path(self.args.report)
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_text(json.dumps(self.stats, ensure_ascii=False, indent=2), encoding="utf-8")
        print("")
        print(f"完成：本轮写入条目 {self.stats['writtenEntries']}，写盘记录 {self.stats['writtenRecords']}")
        print(f"存储现有条目 {self.stats['totalEntries']}，去重文献元数据 {self.stats['totalPapers']}")
        print(f"本轮 OpenAlex 请求 {self.client.used}"
              + (f"，服务端剩余 {self.client.remaining}/{self.client.limit}" if self.client.remaining is not None else ""))
        pend = self.stats
        print(f"待办池 {pend['pendingTotal']}：已写 {pend['pendingWithEntry']} · 无法解析 {pend['pendingUnresolved']} · 待继续 {pend['pendingLeft']}")
        if pend["unresolvedReasons"]:
            print("未解析原因:")
            for reason, n in pend["unresolvedReasons"].items():
                print(f"  {n:>4}  {reason[:120]}")
        if self.args.report:
            print(f"报告: {self.args.report}")


# --------------------------------------------------------------------------
# CLI
# --------------------------------------------------------------------------

def build_parser():
    p = argparse.ArgumentParser(description="Zotero 库扫描与全库引用关系挖掘")
    sub = p.add_subparsers(dest="cmd")

    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--profile", default=None, help="Zotero profile 目录（默认自动探测）")
    common.add_argument("--db", default=None, help="zotero.sqlite 路径（默认读 prefs.js 的 dataDir）")

    ps = sub.add_parser("scan", parents=[common], help="扫描并分类库内条目（只读）")
    ps.add_argument("--scan-json", default=str(DEFAULT_SCAN_JSON), help="分类报告 JSON 输出路径")
    ps.add_argument("--scan-csv", default=str(DEFAULT_SCAN_CSV), help="条目分类清单 CSV 输出路径")

    pm = sub.add_parser("mine", parents=[common], help="批量挖掘学术条目引用关系并写入 relations 存储")
    pm.add_argument("--relations", default=None, help="relations JSON 路径（默认 profile 下）")
    pm.add_argument("--cache", default=str(DEFAULT_CACHE), help="请求缓存 SQLite 路径")
    pm.add_argument("--report", default=str(DEFAULT_REPORT), help="运行报告 JSON 输出路径（空字符串不写）")
    pm.add_argument("--api-key", default=None, help="OpenAlex API Key（或环境变量 OPENALEX_API_KEY）")
    pm.add_argument("--email", default=None, help="OpenAlex polite pool 邮箱（或 OPENALEX_EMAIL）")
    pm.add_argument("--types", default=None, help="逗号分隔的 Zotero 类型（默认六类学术文献/书籍）")
    pm.add_argument("--keys", default=None, help="只处理指定 itemKey（逗号分隔）")
    pm.add_argument("--limit", type=int, default=0, help="只处理前 N 条待办")
    pm.add_argument("--refresh", action="store_true", help="重抓已存在条目（覆盖旧记录）")
    pm.add_argument("--retry-unresolved", action="store_true", help="重试之前判定为无法解析的条目")
    pm.add_argument("--only-doi", action="store_true", help="只处理带有效 DOI 的条目")
    pm.add_argument("--resolve-only", action="store_true", help="只做 DOI 解析与计划统计，不抓参考文献/施引")
    pm.add_argument("--dry-run", action="store_true", help="不发起网络请求，只读缓存做计划")
    pm.add_argument("--max-refs", type=int, default=200, help="每条目最多保留的参考文献数（默认 200）")
    pm.add_argument("--max-citations", type=int, default=20, help="每条目最多保留的施引文献数（默认 20）")
    pm.add_argument("--max-requests", type=int, default=None, help="本轮最多发起的 OpenAlex 请求数（默认受服务端预算限制）")
    pm.add_argument("--workers", type=int, default=4, help="并发请求数（默认 4）")
    pm.add_argument("--batch-size", type=int, default=30, help="每批处理的条目数（默认 30）")
    pm.add_argument("--batch-commit", type=int, default=None, help="每隔多少条写盘（默认每批一次）")
    pm.add_argument("--quiet", action="store_true", help="减少输出")
    return p


def main(argv=None):
    parser = build_parser()
    args = parser.parse_args(argv)
    if args.cmd == "scan":
        args.scan_json = args.scan_json or None
        args.scan_csv = args.scan_csv or None
        run_scan(args)
        return 0
    if args.cmd == "mine":
        if args.report == "":
            args.report = None
        miner = Miner(args)
        miner.run()
        return 0
    parser.print_help()
    return 2


if __name__ == "__main__":
    sys.exit(main())
