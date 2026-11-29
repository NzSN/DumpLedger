#!/usr/bin/env python3
"""Turn a TLC -dump dot graph into compact, colorized DOT.

Two outputs:
  1. Full 214-state graph with short labels (for zooming; wide).
  2. Phase-collapsed graph: states that agree on clock, dump/PDB
     phase and disposition, deadline presence, triggers, warmth, and
     whether a reference edge exists are merged. That is the readable
     TLC-derived figure.
"""
import re
import sys
from collections import defaultdict
from pathlib import Path

SRC = Path(sys.argv[1])
DST_FULL = Path(sys.argv[2])
DST_COLLAPSED = Path(sys.argv[3])

text = SRC.read_text()

# Nodes are 'id [label="..."]' not preceded by '->'.
node_re = re.compile(
    r'(?<!-> )(?P<id>-?\d+)\s*\[label="(?P<label>(?:\\.|[^"\\])*)"(?P<rest>[^\]]*)\]',
)
edge_re = re.compile(
    r'(-?\d+)\s*->\s*(-?\d+)\s*\[label="([^"]*)"',
)

def parse_label(raw):
    lab = raw.replace("\\n", "\n").replace('\\"', '"')
    def f(name):
        m = re.search(rf"{name} = ([^\n]+)", lab)
        return m.group(1).strip() if m else None
    def mv(raw):
        if raw is None:
            return None
        m = re.search(r':>\s*("?)([^")]+)\1\s*\)', raw)
        return m.group(2).strip() if m else raw
    clock = f("clock")
    if clock is None:
        return None  # not a state node
    clock = int(clock)
    dphase = mv(f("dumpPhase"))
    ddisp = mv(f("dumpDisp"))
    duse = int(mv(f("dumpUse")))
    ddead = mv(f("dumpDeadline"))
    dtrig = mv(f("dumpTrigger"))
    pphase = mv(f("pdbPhase"))
    puse = int(mv(f("pdbUse")))
    ptrig = mv(f("pdbTrigger"))
    refs = f("refs")
    readers = f("readers")
    receipts = f("receipts")
    has_ref = refs != "{}"
    has_rdr = readers != "{}"
    has_rec = receipts != "{}"
    has_pi = ddead != "none"
    # Windows are both 1 in the tiny config.
    dcold = duse + 1 <= clock
    pcold = puse + 1 <= clock
    return dict(
        clock=clock, dphase=dphase, ddisp=ddisp, duse=duse, ddead=ddead,
        has_pi=has_pi, dtrig=dtrig, pphase=pphase, puse=puse, ptrig=ptrig,
        has_ref=has_ref, has_rdr=has_rdr, has_rec=has_rec,
        dcold=dcold, pcold=pcold,
    )


def colors(dphase, pphase):
    fill = {
        "available": "#D6E4F0",
        "rejected": "#C5D5C5",
        "archiving": "#4C78A8",
        "archived": "#2C5A86",
    }.get(dphase, "#EEEEEE")
    font = "white" if dphase in {"archiving", "archived"} else "#222222"
    border = {
        "live": "#333333",
        "archiving": "#E45756",
        "archived": "#8B2E1F",
    }.get(pphase, "#333333")
    pen = "2.2" if pphase != "live" else "1.0"
    return fill, font, border, pen


def short_label(p, extra=""):
    pi = "—" if not p["has_pi"] else p["ddead"]
    dtrig = "" if p["dtrig"] == "none" else f"/{p['dtrig']}"
    ptrig = "" if p["ptrig"] == "none" else f"/{p['ptrig']}"
    dw = "cold" if p["dcold"] else "warm"
    pw = "cold" if p["pcold"] else "warm"
    ref = "ref" if p["has_ref"] else "no-ref"
    lines = [
        f"t={p['clock']}  {ref}{extra}",
        f"dump: {p['dphase']} {p['ddisp']}{dtrig}  {dw}  π={pi}",
        f"pdb:  {p['pphase']}{ptrig}  {pw}",
    ]
    if p["has_rec"]:
        lines.append("receipt")
    return "\\n".join(lines)

ACTION_COLOR = {
    "Tick": "#72B7B2",
    "SetRelease": "#54A24B",
    "SetDeadline": "#54A24B",
    "FirstRef": "#54A24B",
    "ReleaseReader": "#54A24B",
    "BeginLruDump": "#4C78A8",
    "BeginDeadline": "#4C78A8",
    "FinishDump": "#2C5A86",
    "BeginLruPdb": "#E45756",
    "ExplicitPdb": "#54A24B",
    "FinishLruPdb": "#B83B3B",
    "FinishExplicitPdb": "#B83B3B",
    "CancelPdb": "#F58518",
    "RestoreDump": "#2E7A2E",
    "RestorePdb": "#2E7A2E",
    "ReusePdb": "#2E7A2E",
}

nodes = {}
for m in node_re.finditer(text):
    parsed = parse_label(m.group("label"))
    if not parsed:
        continue
    nid = m.group("id")
    rest = m.group("rest")
    is_init = "filled" in rest
    fill, font, border, pen = colors(parsed["dphase"], parsed["pphase"])
    nodes[nid] = dict(p=parsed, init=is_init, fill=fill, font=font, border=border, pen=pen)

edges = []
for m in edge_re.finditer(text):
    a, b, act = m.group(1), m.group(2), m.group(3)
    if a in nodes and b in nodes:
        edges.append((a, b, act))

print(f"parsed nodes={len(nodes)} edges={len(edges)} inits={sum(1 for n in nodes.values() if n['init'])}")

# --- collapse by protocol-relevant signature (not last-use integers, not readers)
def sig(p):
    # Protocol skeleton actually reached by TLC. Clock, last-use integers,
    # deadline value, warmth, readers, and receipts are merged; xN in the
    # label is the number of concrete states in the class.
    return (
        p["dphase"], p["ddisp"], p["dtrig"],
        p["pphase"], p["ptrig"], p["has_ref"],
    )

groups = defaultdict(list)
for nid, n in nodes.items():
    groups[sig(n["p"])].append(nid)
print(f"collapsed groups={len(groups)}")


def header(kind, n_nodes, extra):
    return f'''// {kind}
// Tiny protocol fragment of LRURetention: 1 dump, 1 PDB, MaxTime=1,
// both modes enforce, windows = 1.  Not the full safety campaign.
// Not a live-system trace.
digraph {kind} {{
  graph [
    rankdir=TB
    bgcolor="white"
    fontname="Helvetica"
    fontsize=15
    label="{extra}"
    labelloc=t
    pad="0.3"
    nodesep="0.28"
    ranksep="0.55"
    splines=true
  ];
  node [fontname="Helvetica", fontsize=9, shape=box, style="rounded,filled"];
  edge [fontname="Helvetica", fontsize=8];
  subgraph cluster_legend {{
    label="Fill = dump phase;  red/dark border = PDB archiving or archived";
    fontsize=10; style="rounded,filled"; fillcolor="#FAFAFA"; color="#BBBBBB";
    l1 [label="dump available", fillcolor="#D6E4F0", color="#333333"];
    l2 [label="dump archiving", fillcolor="#4C78A8", fontcolor="white", color="#333333"];
    l3 [label="dump archived", fillcolor="#2C5A86", fontcolor="white", color="#333333"];
    l4 [label="PDB archiving / archived", fillcolor="white", color="#E45756", penwidth=2.2];
    l1 -> l2 -> l3 -> l4 [style=invis];
  }}
'''


def emit_full():
    extra = (
        "Tiny TLC state graph (protocol fragment)\\n"
        f"1 dump, 1 PDB, MaxTime=1, enforce/enforce — {len(nodes)} states, {len(edges)} edges\\n"
        "TLA+ design model, not a live-system trace, not the full safety campaign"
    )
    out = [header("TinyStateGraph", len(nodes), extra)]
    for nid, n in nodes.items():
        ex = 'peripheries=2, penwidth=2.4, xlabel="init"' if n["init"] else f'penwidth={n["pen"]}'
        lab = short_label(n["p"])
        out.append(
            f'  "n{nid}" [label="{lab}", fillcolor="{n["fill"]}", fontcolor="{n["font"]}", '
            f'color="{n["border"]}", {ex}];'
        )
    for a, b, act in edges:
        col = ACTION_COLOR.get(act, "#555555")
        out.append(f'  "n{a}" -> "n{b}" [label="{act}", color="{col}", fontcolor="{col}"];')
    out.append("}\n")
    return "\n".join(out)


def emit_collapsed():
    id2g = {}
    gnodes = {}
    for i, (s, ids) in enumerate(sorted(groups.items(), key=lambda kv: kv[0])):
        gid = f"s{i}"
        for nid in ids:
            id2g[nid] = gid
        proto = nodes[ids[0]]
        extra = f"  ×{len(ids)}" if len(ids) > 1 else ""
        p0 = proto["p"]
        dtrig = "" if p0["dtrig"] == "none" else f"/{p0['dtrig']}"
        ptrig = "" if p0["ptrig"] == "none" else f"/{p0['ptrig']}"
        ref = "ref" if p0["has_ref"] else "no-ref"
        lab = f"{ref}{extra}\\ndump: {p0['dphase']} {p0['ddisp']}{dtrig}\\npdb:  {p0['pphase']}{ptrig}"
        gnodes[gid] = dict(proto, lab=lab,
                           init=any(nodes[n]["init"] for n in ids), count=len(ids))
    seen = set()
    gedges = []
    for a, b, act in edges:
        key = (id2g[a], id2g[b], act)
        if key not in seen:
            seen.add(key)
            gedges.append(key)
    extra = (
        "Collapsed TLC state graph (protocol fragment)\\n"
        f"1 dump, 1 PDB, MaxTime=1, enforce/enforce — {len(gnodes)} nodes "
        f"(merged from {len(nodes)} states; ×N is multiplicity)\\n"
        "States that agree on clock, phases, disposition, deadline, triggers,\\n"
        "warmth, and reference-edge presence are merged. Not a live-system trace."
    )
    out = [header("TinyStateGraphCollapsed", len(gnodes), extra)]
    for gid, n in gnodes.items():
        ex = 'peripheries=2, penwidth=2.4, xlabel="init"' if n["init"] else f'penwidth={n["pen"]}'
        out.append(
            f'  "{gid}" [label="{n["lab"]}", fillcolor="{n["fill"]}", fontcolor="{n["font"]}", '
            f'color="{n["border"]}", {ex}];'
        )
    for a, b, act in gedges:
        col = ACTION_COLOR.get(act, "#555555")
        out.append(f'  "{a}" -> "{b}" [label="{act}", color="{col}", fontcolor="{col}"];')
    out.append("}\n")
    return "\n".join(out), len(gnodes), len(gedges)


def emit_phase():
    """Coarser, readable figure: merge on dump phase, dump disposition, PDB phase only."""
    id2g = {}
    gnodes = {}
    groups_p = defaultdict(list)
    for nid, n in nodes.items():
        groups_p[(n["p"]["dphase"], n["p"]["ddisp"], n["p"]["pphase"])].append(nid)
    for i, (s, ids) in enumerate(sorted(groups_p.items(), key=lambda kv: kv[0])):
        gid = f"s{i}"
        for nid in ids:
            id2g[nid] = gid
        proto = nodes[ids[0]]
        p0 = proto["p"]
        extra = f"  ×{len(ids)}" if len(ids) > 1 else ""
        lab = f"dump: {p0['dphase']} {p0['ddisp']}\npdb:  {p0['pphase']}{extra}"
        gnodes[gid] = dict(proto, lab=lab,
                           init=any(nodes[n]["init"] for n in ids), count=len(ids))
    seen = set()
    gedges = []
    for a, b, act in edges:
        ga, gb = id2g[a], id2g[b]
        if ga == gb:
            continue  # omit self-loops (Tick, etc.)
        key = (ga, gb, act)
        if key not in seen:
            seen.add(key)
            gedges.append(key)
    extra = (
        "Collapsed TLC state graph (protocol phases)\\n"
        f"1 dump, 1 PDB, MaxTime=1, enforce/enforce — {len(gnodes)} phase classes "
        f"(merged from {len(nodes)} states; ×N is multiplicity)\\n"
        "States that agree on dump phase, dump disposition, and PDB phase are merged.\\n"
        "Archive, not delete.  Restore in place.  Self-loops omitted.  Not a live-system trace."
    )
    out = [header("TinyStateGraphPhase", len(gnodes), extra)]
    for gid, n in gnodes.items():
        ex = 'peripheries=2, penwidth=2.4, xlabel="init"' if n["init"] else f'penwidth={n["pen"]}'
        out.append(
            f'  "{gid}" [label="{n["lab"]}", fillcolor="{n["fill"]}", fontcolor="{n["font"]}", '
            f'color="{n["border"]}", {ex}];'
        )
    for a, b, act in gedges:
        col = ACTION_COLOR.get(act, "#555555")
        out.append(f'  "{a}" -> "{b}" [label="{act}", color="{col}", fontcolor="{col}"];')
    out.append("}\n")
    return "\n".join(out), len(gnodes), len(gedges)


DST_FULL.write_text(emit_full())
body, cn, ce = emit_collapsed()
DST_COLLAPSED.write_text(body)
print(f"wrote {DST_FULL}")
print(f"wrote {DST_COLLAPSED} nodes={cn} edges={ce}")
phase_path = DST_COLLAPSED.with_name("lru-states-phase.dot")
pbody, pn, pe = emit_phase()
phase_path.write_text(pbody)
print(f"wrote {phase_path} nodes={pn} edges={pe}")
