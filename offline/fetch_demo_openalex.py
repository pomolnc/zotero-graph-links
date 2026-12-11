#!/usr/bin/env python3
"""Offline Zotero-Graph test using OpenAlex (no key, no S2 rate limit).

Fetches one seed paper, its references and citers, computes bibliographic
coupling + co-citation edges, and writes:
  graph-data.json  - nodes/edges consumed by the viewer
  demo.html        - self-contained standalone graph viewer

Usage:
  python fetch_demo_openalex.py --doi 10.48550/arXiv.1706.03762 --proxy http://127.0.0.1:7897
"""
import argparse
import json
import math
import sys
import time
import subprocess
import urllib.parse
from collections import Counter
from pathlib import Path

BASE = "https://api.openalex.org/works"
SELECT = "id,doi,display_name,publication_year,cited_by_count,referenced_works,primary_location,authorships"
HERE = Path(__file__).resolve().parent


def get(url, proxy, retries=4):
    """Use curl for HTTPS; the proxy tunnel is more reliable than urllib here."""
    cmd = ["curl", "-sS", "-m", "40", "-A", "zotero-graph-offline-test/0.1"]
    if proxy:
        cmd += ["-x", proxy]
    cmd.append(url)
    last_error = None
    for attempt in range(retries):
        result = subprocess.run(cmd, capture_output=True, text=True)
        if result.returncode == 0 and result.stdout.strip():
            try:
                return json.loads(result.stdout)
            except json.JSONDecodeError as exc:
                last_error = f"invalid JSON: {result.stdout[:120]}"
        else:
            last_error = (result.stderr or "empty response").strip()[:200]
        if attempt < retries - 1:
            wait = 2 ** attempt
            print(f"  request failed ({last_error}); retry in {wait}s", file=sys.stderr)
            time.sleep(wait)
    raise RuntimeError(f"request failed: {last_error}")


def short_id(url_or_id):
    return str(url_or_id or "").rsplit("/", 1)[-1]


def normalize(paper, relation):
    ids = paper.get("ids") or {}
    doi = paper.get("doi") or ids.get("doi") or ""
    authors = []
    for a in (paper.get("authorships") or [])[:8]:
        name = ((a.get("author") or {}).get("display_name") or "")
        if name:
            authors.append({"name": name})
    location = paper.get("primary_location") or {}
    source = location.get("source") or {}
    return {
        "paperId": short_id(paper.get("id")),
        "externalIds": {"DOI": doi.replace("https://doi.org/", ""),
                        "OpenAlexID": short_id(paper.get("id"))},
        "title": paper.get("display_name") or paper.get("title") or "(untitled)",
        "year": paper.get("publication_year"),
        "authors": authors,
        "citationCount": paper.get("cited_by_count") or 0,
        "venue": source.get("display_name") or "",
        "url": paper.get("id") or "",
        "relation": relation,
        "_refs": {short_id(x) for x in (paper.get("referenced_works") or [])}
    }


def idf(df, total, key):
    return math.log(1 + total / max(1, df.get(key, 0)))


def weighted_jaccard(a, b, df, total):
    if not a or not b:
        return 0.0, 0
    inter = union = shared = 0.0
    for key in a | b:
        w = idf(df, total, key)
        if key in a and key in b:
            inter += w
            shared += 1
        if key in a or key in b:
            union += w
    return (inter / union if union else 0.0), int(shared)


def build_graph(seed_raw, refs, citers, max_nodes):
    seed_id = short_id(seed_raw["id"])
    seed_refs = {short_id(x) for x in seed_raw.get("referenced_works") or []}

    candidates = {}
    for p in refs:
        n = normalize(p, "reference")
        if n["paperId"] != seed_id:
            candidates.setdefault(n["paperId"], n)
    for p in citers:
        n = normalize(p, "citation")
        if n["paperId"] != seed_id:
            candidates.setdefault(n["paperId"], n)

    top = sorted(candidates.values(), key=lambda p: -p["citationCount"])[:max_nodes]
    citer_refs = {c["paperId"]: c["_refs"] for c in top if c["relation"] == "citation"}
    for p in top:
        p["_citedBy"] = {cid for cid, refs_set in citer_refs.items() if p["paperId"] in refs_set}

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
            if rc < 2 and cc < 2:
                continue
            score = 0.5 * rs + 0.5 * cs if cc else rs
            if score > 0:
                edges.append({"source": a["paperId"], "target": b["paperId"], "sim": round(score, 4),
                              "sharedRef": rc, "sharedCite": cc, "kind": "similarity"})
    for p in top:
        shared = len(p["_refs"] & seed_refs)
        base = .45 if p["relation"] == "reference" else .35
        sim = min(.85, base + shared / 20) if shared >= 2 else base
        edges.append({"source": seed_id, "target": p["paperId"], "sim": round(sim, 4),
                      "sharedRef": 0, "sharedCite": 0, "kind": "seed"})

    score = Counter()
    for e in edges:
        for key in (e["source"], e["target"]):
            if key != seed_id:
                score[key] = max(score[key], e["sim"])
    chosen = sorted(top, key=lambda p: -score[p["paperId"]])[:max_nodes - 1]
    chosen_ids = {seed_id} | {p["paperId"] for p in chosen}
    kept = [e for e in edges if e["source"] in chosen_ids and e["target"] in chosen_ids]
    per_node = {}
    for e in kept:
        per_node.setdefault(e["source"], []).append(e)
        per_node.setdefault(e["target"], []).append(e)
    keep = set()
    for lst in per_node.values():
        for e in sorted(lst, key=lambda x: -x["sim"])[:6]:
            keep.add(id(e))

    seed_node = normalize(seed_raw, "seed")
    nodes = []
    for p in [seed_node] + chosen:
        clean = {k: v for k, v in p.items() if not k.startswith("_")}
        # 关键：边用 id 关联节点，必须与 paperId 一致，否则渲染时所有边被丢弃
        clean["id"] = clean.get("paperId")
        nodes.append(clean)
    return {"seedId": seed_id, "seedTitle": seed_node["title"],
            "nodes": nodes, "edges": [e for e in kept if id(e) in keep]}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--doi", default="10.48550/arXiv.1706.03762")
    ap.add_argument("--proxy", default="")
    ap.add_argument("--max-refs", type=int, default=80)
    ap.add_argument("--max-citers", type=int, default=30)
    ap.add_argument("--max-nodes", type=int, default=50)
    args = ap.parse_args()

    print(f"[1/4] Resolve seed DOI {args.doi}")
    seed = get(f"{BASE}/doi:{urllib.parse.quote(args.doi)}?select={SELECT}", args.proxy)
    print(f"  seed: {seed.get('display_name')} ({short_id(seed['id'])})")

    print("[2/4] Fetch citers")
    citers = get(f"{BASE}?filter=cites:{short_id(seed['id'])}&per-page={args.max_citers}&select={SELECT}",
                 args.proxy).get("results", [])
    print(f"  citers={len(citers)}")

    print("[3/4] Fetch seed references metadata")
    ref_ids = [short_id(x) for x in (seed.get("referenced_works") or [])[:args.max_refs]]
    refs = []
    for start in range(0, len(ref_ids), 40):
        batch = ref_ids[start:start + 40]
        filt = "openalex_id:" + "|".join(batch)
        refs.extend(get(f"{BASE}?filter={urllib.parse.quote(filt, safe='|:')}&per-page=40&select={SELECT}",
                        args.proxy).get("results", []))
        print(f"  {min(start + 40, len(ref_ids))}/{len(ref_ids)}")
    print(f"  refs={len(refs)}")

    print("[4/4] Build graph + write files")
    graph = build_graph(seed, refs, citers, args.max_nodes)
    (HERE / "graph-data.json").write_text(json.dumps(graph, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"  {len(graph['nodes'])} nodes, {len(graph['edges'])} edges")

    html = (HERE / "graph-template.html").read_text(encoding="utf-8")
    payload = json.dumps(graph, ensure_ascii=False).replace("</", "<\\/")
    html = html.replace("/*__GRAPH_DATA__*/", "window.__GRAPH_DATA__ = " + payload + ";")
    out = HERE / "demo.html"
    out.write_text(html, encoding="utf-8")
    print(f"  standalone viewer -> {out}")


if __name__ == "__main__":
    main()
