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
zg-force-hint = Dragging a slider recomputes immediately and unpins fixed nodes; adjusted nodes rejoin the layout
zg-force-disabled-hint = Radial and timeline are deterministic layouts with no physics, so force parameters have no effect here
zg-timeline-unknown = Year unknown
zg-legend-isolated = Isolated (no links to other papers in this graph)
zg-layout-status-force = Force-directed layout (continued from current positions)
zg-layout-status-radial = Radial layout (seed at centre, rings by hop count and similarity)
zg-layout-status-timeline = Timeline layout (one column per year, unknown years leftmost)
