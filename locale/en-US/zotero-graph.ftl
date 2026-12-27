zotero-graph-menu =
    .label = Generate related-paper graph…
    .accesskey = G

zotero-graph-itemmenu =
    .label = Generate related-paper graph…

# Item pane sections: these messages must be attribute-only. A plain value
# (`xxx = Some Label`) makes the l10n engine set textContent on the
# data-l10n-id-bearing collapsible-section, wiping its header and body.
zotero-graph-refs-header =
    .label = References & Citations

zotero-graph-refs-header-sidenav =
    .tooltiptext = References & Citations

zotero-graph-net-header =
    .label = Relation Graph

zotero-graph-net-header-sidenav =
    .tooltiptext = Relation Graph

# Graph window layout controls. These are value messages: content/graph.js pulls them with
# the Localization API and writes textContent itself — it does not rely on data-l10n-id
# auto-fill, so the value form is correct here. The section messages above must stay
# attribute-only; do not mix the two forms.
zg-layout-label = Layout
zg-layout-force = Force-directed
zg-layout-radial = Radial
zg-layout-timeline = Timeline
zg-show-edges = Show edges
zg-show-edges-title = { $edges } edges · threshold { $threshold } (above the threshold all edges are hidden by default; tick to force-show all)
zg-show-edges-timeline = Timeline draws no edges
zg-edges-hidden-notice = Edges hidden: { $edges } total, above the threshold of { $threshold }
zg-edges-show-action = Show edges
zg-force-hint = Dragging a slider relayouts immediately; previously pinned nodes are released and rejoin the layout
zg-force-toggle = Layout parameters
zg-force-toggle-collapse = Hide layout parameters
zg-force-repulsion = Node repulsion (higher spreads nodes further apart)
zg-force-attraction = Link attraction (higher pulls linked papers closer)
zg-force-link-distance = Ideal link length (higher puts linked papers further apart)
zg-force-disabled-hint = Radial and timeline are deterministic layouts with no physics, so force parameters have no effect here
zg-timeline-unknown = Year unknown
zg-timeline-unknown-count = Year unknown ({ $count } papers)
zg-legend-toggle = Legend
zg-legend-timeline = Dots = 1 paper; one column per year stacked upward (taller = more papers); key papers labelled above, unknown years listed below
zg-legend-toggle-collapse = Hide legend
zg-help-toggle = Controls
zg-help-toggle-collapse = Hide controls
zg-legend-isolated = Isolated (no links to other papers in this graph)
zg-layout-status-force = Force-directed layout (continued from current positions)
zg-layout-status-radial = Radial layout (seed at centre, rings by hop count and similarity)
zg-layout-status-radial-overview = Radial layout (centre is the most linked paper, others ringed by hop count)
zg-layout-status-timeline = Timeline chart (horizontal year axis, key papers labelled, unknown years listed separately)

# ---- Library / collection overview ----
# Value messages, fetched by content/graph.js through the Localization API.
zg-overview-title = Library overview
zg-overview-scope-label = Scope
zg-overview-scope-library = Whole library
zg-overview-scope-collection = Current collection
zg-overview-reload = Recompute coverage
zg-overview-show-unfetched = Show no-record
zg-overview-coverage = Showing { $kept } of { $total } papers · with records { $fetched } · no records { $unfetched } · isolated { $isolated }
zg-overview-coverage-hidden = Showing { $kept } of { $total } papers · in library with records { $fetched } · isolated { $isolated } · no-record hidden { $hidden }
zg-overview-empty-unfetched = All { $total } papers in this scope have no saved citation records; { $hidden } no-record nodes are hidden
zg-overview-empty-unfetched-hint = Build an item graph once to fetch references/citations, tick “Show no-record” to draw them anyway, or switch Scope to “Whole library”
zg-overview-empty-filtered = No nodes match the current filters
zg-overview-details = Details
zg-overview-details-collapse = Hide details
zg-overview-warn-truncated = { $dropped } papers truncated
zg-overview-warn-conflicts = { $count } identity conflicts
zg-overview-warn-no-center = Nothing is linked; the centre is only a layout anchor
zg-overview-warn-more = View details
zg-overview-edges = Edge evidence: in-library citations { $cite } (mutual { $mutual } · one-sided { $oneSided }) · bibliographic coupling { $coupling } · co-citation { $cocitation }
zg-overview-truncated = Truncated: { $dropped } more papers not shown ({ $droppedFetched } with records · { $droppedUnfetched } without)
zg-overview-truncated-rule = Truncation rule: kept { $kept }, connected papers by link count, isolated papers have their own quota
zg-overview-conflicts = Identity conflicts: { $count } records matched duplicate local items (one DOI or external ID maps to several items); the same-library, smallest itemID pick was used
zg-overview-records = Record side: { $outside } point outside the scope · { $ambiguous } matched only tentatively · { $broken } snapshots point at deleted items · { $unresolved } unrecognised
zg-overview-revalidated = Identity recheck: { $recovered } records previously unmatched are identified now, { $revalidated } re-confirmed, { $snapshot } reused their snapshot (item still present)
zg-overview-readonly = Overview does not go online: it draws saved records only, so a missing line does not mean no relationship
zg-overview-force-budget = Force layout ran { $iterations } iterations without settling, so it stops here; click Reflow or adjust the layout parameters to continue; radial and timeline do not wait
zg-toast-close = Close notification
zg-overview-no-center = Nothing is linked in this graph, so the centre below is just a layout anchor, not a backbone
zg-overview-status = Overview: showing { $kept } of { $total } papers · with records { $fetched } · isolated { $isolated }
zg-overview-loading = Reading saved citation records…
zg-overview-indexing = Building local library index…
zg-overview-no-items = No usable items in the current scope
zg-overview-empty-collection = Collection "{ $name }" has no items; fell back to the whole library
zg-overview-no-collection = No collection was selected when the window opened
zg-overview-filter-label = Coverage
zg-overview-filter-all = All
zg-overview-filter-fetched = Has records
zg-overview-filter-isolated = Isolated

zg-legend-cite = In-library citation (directed)
zg-legend-coupling = Bibliographic coupling (shared references)
zg-legend-cocitation = Co-citation (cited together by the same papers)
zg-legend-seed-style = Uniform node size · opacity shows similarity to the seed (weighted overlap of shared references and citing papers; more opaque = closer)
zg-filter-similarity = Similarity
zg-filter-edge-strength = Edge strength
zg-filter-similarity-tip = Similarity to the seed: weighted overlap of references and citing papers shared with it; higher means closer
zg-filter-edge-strength-tip = Weighted overlap of references or citing papers shared by two papers; in-library citation records count as 100%
zg-timeline-axis-note = Vertical axis: papers of a year stack upward, one dot each — the taller the column, the more papers that year

zg-detail-degree = Breakdown
zg-detail-degree-value = cited by { $inCount } · cites { $outCount }
zg-detail-fetched = Record state
zg-detail-never-fetched = No records (no saved records for this item)
zg-detail-records = With records: cites { $references } · cited by { $citations }
zg-detail-island = Why isolated
zg-detail-island-why = No saved citation relation to any other paper here, and no shared references either
zg-detail-observed = Records saved at

# ---- Sidebar action button labels ----
zg-action-open = Open
zg-action-open-zotero = Open in Zotero
zg-action-open-zotero-tip = Select this item in the Zotero main window
zg-action-open-web = Open web page
zg-action-open-web-tip = Open this paper's page in the browser
zg-action-open-unavailable = Nothing to open
zg-action-import = Import to Zotero
zg-action-import-unavailable = No source to import from
zg-action-need-graph = Generate a graph first
zg-action-need-selection = Select a node first

zotero-graph-overview-menu =
    .label = Library overview graph…
    .accesskey = O

# ---- Cloud sync (read-only badge in the graph window toolbar) ----
# Value messages fetched by content/graph.js via textf; the switch and progress live in Zotero Settings.
zg-sync-badge-idle = Cloud sync: { $synced } / { $local } uploaded
zg-sync-badge-pending = Cloud sync: { $pending } pending
zg-sync-badge-uploading = Cloud sync: uploading { $done } / { $total }
zg-sync-badge-pulling = Cloud sync: merging remote changes
zg-sync-badge-error = Cloud sync: error (see Settings)
zg-sync-badge-title = Syncs citation records through official Zotero sync in the dedicated collection "{ $collection }"; do not edit these sync notes. Switch and progress are in Zotero Settings → Zotero Graph Links → Cloud Sync.
