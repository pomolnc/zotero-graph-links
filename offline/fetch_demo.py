#!/usr/bin/env python3
"""Offline Zotero-Graph test: fetch one paper from Semantic Scholar, build graph data.

Outputs:
  graph-data.json  - nodes/edges in the same shape used by ZoteroGraphSimilarity
  demo.html        - self-contained HTML renderer (data embedded)

Usage:
  python fetch_demo.py --doi 10.48550/arXiv.1706.03762 --proxy http://127.0.0.1:7897
"""
import argparse
import json
import math
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from pathlib import Path

BASE = "https://api.semanticscholar.org/graph/v1/"
MIN_FIELDS = "paperId,externalIds,title,year,authors,citationCount"
BASIC_FIELDS = MIN_FIELDS + ",abstract,venue,referenceCount,url"
HERE = Path(__file__).resolve().parent


def fetch(url, proxy=None, retries=6):
    headers = {"Accept": "application/json", "User-Agent": "zotero-graph-offline-test/0.1"}
    opener = urllib.request.build_opener(
        urllib.request.ProxyHandler({"http": proxy, "https": proxy} if proxy else {})
    )
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers=headers)
            with opener.open(req, timeout=30) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            if exc.code in (429, 500, 502, 503, 504) and attempt < retries - 1:
                wait = min(30, 2 ** attempt)
                print(f"  HTTP {exc.code}; retry in {wait}s", file=sys.stderr)
                time.sleep(wait)
                continue
            raise RuntimeError(f"HTTP {exc.code}: {exc.read()[:200]!r}") from exc
        except Exception as exc:  # noqa: BLE001
            if attempt < retries - 1:
                time.sleep(2 ** attempt)
                continue
            raise
    raise RuntimeError("fetch failed")


def request(path, proxy, pause=1.4):
    time.sleep(pause)
    return fetch(BASE + path, proxy)


def paged(path, fields, max_rows, proxy):
    out, offset = [], 0
    while len(out) < max_rows:
        sep = "&" if "?" in path else "?"
        url = f"{path}{sep}fields={fields}&limit={min(1000, max_rows - len(out))}&offset={offset}"
        rows = request(url, proxy).get("data", [])
        out.extend(rows)
        if len(rows) < min(1000, max_rows - len(out)):
            break
        offset += len(rows)
    return out


def pick(row):
    return row.get("citedPaper") or row.get("citingPaper") or row.get("paper") or row


def idf(df, total, key):
    return math.log(1 + total / max(1, df.get(key, 0)))


def weighted_jaccard(a, b, df, total):
    set_a, set_b = set(a or []), set(b or [])
    if not set_a or not set_b:
        return 0.0, 0
    inter = union = shared = 0.0
    for key in set_a | set_b:
        w = idf(df, total, key)
        if key in set_a and key in set_b:
            inter += w
            shared += 1
        if key in set_a or key in set_b:
            union += w
    return (inter / union if union else 0.0), int(shared)


def build_graph(seed, ref_rows, cite_rows, candidate_refs, max_nodes=50, min_shared=2):
    seed_id = seed["paperId"]
    seed_refs = {p["paperId"] for p in map(pick, ref_rows) if p and p.get("paperId")}

    candidates = {}
    for row in ref_rows:
        p = pick(row)
        if p and p.get("paperId") and p["paperId"] != seed_id:
            p = dict(p)
            p["relation"] = "reference"
            candidates.setdefault(p["paperId"], p)
    for row in cite_rows:
        p = pick(row)
        if p and p.get("paperId") and p["paperId"] != seed_id:
            p = dict(p)
            p.setdefault("relation", "citation")
            candidates.setdefault(p["paperId"], p)

    sorted_candidates = sorted(candidates.values(), key=lambda p: -(p.get("citationCount") or 0))
    top = [dict(p, _refs=set(candidate_refs.get(p["paperId"], [])), _citedBy=set()) for p in sorted_candidates[:max_nodes]]

    # citing papers are the seed's citers; their reference lists indicate shared citation context
    citing_ids = {p["paperId"] for p in map(pick, cite_rows) if p and p.get("paperId")}
    for paper in top:
        paper["_citedBy"] = {cid for cid in citing_ids if paper["paperId"] in candidate_refs.get(cid, set())}

    df_ref, df_cite = Counter(), Counter()
    for p in top:
        df_ref.update(p["_refs"])
        df_cite.update(p["_citedBy"])
    total_ref, total_cite = sum(df_ref.values()), sum(df_cite.values())

    edges = []
    for i in range(len(top)):
        for j in range(i + 1, len(top)):
            a, b = top[i], top[j]
            rs, rc = weighted_jaccard(a["_refs"], b["_refs"], df_ref, total_ref)
            cs, cc = weighted_jaccard(a["_citedBy"], b["_citedBy"], df_cite, total_cite)
            if rc < min_shared and cc < min_shared:
                continue
            score = 0.5 * rs + 0.5 * cs if cc else rs
            if score <= 0:
                continue
            edges.append({"source": a["paperId"], "target": b["paperId"], "sim": round(score, 4),
                          "sharedRef": rc, "sharedCite": cc, "kind": "similarity"})

    for p in top:
        shared = len(p["_refs"] & seed_refs)
        base = 0.45 if p.get("relation") == "reference" else 0.35
        sim = min(0.85, base + shared / 20) if shared >= 2 else base
        edges.append({"source": seed_id, "target": p["paperId"], "sim": round(sim, 4),
                      "sharedRef": 0, "sharedCite": 0, "kind": "seed"})

    # keep highest-scoring nodes, then top-k edges per node
    score = Counter()
    for e in edges:
        if e["source"] != seed_id:
            score[e["source"]] = max(score[e["source"]], e["sim"])
        if e["target"] != seed_id:
            score[e["target"]] = max(score[e["target"]], e["sim"])
    chosen = sorted(top, key=lambda p: -score[p["paperId"]])[:max_nodes - 1]
    chosen_ids = {seed_id} | {p["paperId"] for p in chosen}
    kept = [e for e in edges if e["source"] in chosen_ids and e["target"] in chosen_ids]

    per_node = {}
    for e in kept:
        per_node.setdefault(e["source"], []).append(e)
        per_node.setdefault(e["target"], []).append(e)
    keep = set()
    for group in per_node.values():
        for e in sorted(group, key=lambda e: -e["sim"])[:6]:
            keep.add(id(e))

    seed_node = {"paperId": seed_id, "title": seed.get("title", "种子文献"), "year": seed.get("year"),
                 "authors": seed.get("authors", []), "citationCount": seed.get("citationCount", 0),
                 "externalIds": seed.get("externalIds", {}), "relation": "seed", "id": seed_id}
    nodes = []
    for p in [seed_node] + chosen:
        clean = {k: v for k, v in p.items() if not k.startswith("_")}
        clean["id"] = clean.get("paperId")
        nodes.append(clean)
    return {"nodes": nodes, "edges": [e for e in kept if id(e) in keep],
            "seedId": seed_id, "seedTitle": seed.get("title", ""), "seedRefsCount": len(seed_refs)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--doi", default="10.48550/arXiv.1706.03762")
    ap.add_argument("--proxy", default="")
    ap.add_argument("--max-nodes", type=int, default=50)
    ap.add_argument("--max-candidates", type=int, default=60)
    args = ap.parse_args()

    doi = args.doi
    print(f"[1/4] Resolve seed DOI {doi}")
    seed = request("paper/DOI:" + urllib.parse.quote(doi, safe="") + "?fields=" +
                   urllib.parse.quote(BASIC_FIELDS), args.proxy)
    if "paperId" not in seed:
        raise RuntimeError("Seed resolution failed: " + json.dumps(seed, ensure_ascii=False)[:300])
    print(f"  seed: {seed.get('title')} ({seed['paperId']})")

    print("[2/4] Fetch seed references / citations")
    ref_rows = paged(f"paper/{seed['paperId']}/references", MIN_FIELDS, 120, args.proxy)
    cite_rows = paged(f"paper/{seed['paperId']}/citations", MIN_FIELDS, 80, args.proxy)
    print(f"  refs={len(ref_rows)} citations={len(cite_rows)}")

    candidates = []
    seen = set()
    for row in ref_rows + cite_rows:
        p = pick(row)
        if p and p.get("paperId") and p["paperId"] != seed["paperId"] and p["paperId"] not in seen:
            seen.add(p["paperId"])
            candidates.append(p)
    candidates.sort(key=lambda p: -(p.get("citationCount") or 0))
    candidates = candidates[:args.max_candidates]

    print(f"[3/4] Fetch reference lists for top {len(candidates)} candidates")
    candidate_refs = {}
    for idx, p in enumerate(candidates, 1):
        rows = paged(f"paper/{p['paperId']}/references", "paperId", 200, args.proxy)
        candidate_refs[p["paperId"]] = [r["paperId"] for r in rows if r.get("paperId")]
        if idx % 10 == 0:
            print(f"  {idx}/{len(candidates)}")

    print("[4/4] Build graph")
    graph = build_graph(seed, ref_rows, cite_rows, candidate_refs, max_nodes=args.max_nodes)
    out_json = HERE / "graph-data.json"
    out_json.write_text(json.dumps(graph, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"  {len(graph['nodes'])} nodes, {len(graph['edges'])} edges -> {out_json}")

    html = (HERE / "graph-template.html").read_text(encoding="utf-8")
    payload = json.dumps(graph, ensure_ascii=False).replace("</", "<\\/")
    html = html.replace("/*__GRAPH_DATA__*/", "window.__GRAPH_DATA__ = " + payload + ";")
    out_html = HERE / "demo.html"
    out_html.write_text(html, encoding="utf-8")
    print(f"  standalone viewer -> {out_html}")


if __name__ == "__main__":
    main()
