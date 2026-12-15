import './styles.css';
import {
  FederatedGatewaySimulator,
  RPC_PRESETS,
  type AuditRecord,
  type ExecutionOutcome,
  type McpServerNode,
  type McpToolSpec,
  type RbacRole
} from './gatewaySim';
import { Topology3DScene } from './topology3d';

type ActiveTab = 'router' | 'servers' | 'policy' | 'audit';

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function pillClassForBreaker(state: McpServerNode['breakerState']): string {
  if (state === 'CLOSED') return 'pill pill-emerald';
  if (state === 'HALF_OPEN') return 'pill pill-amber';
  return 'pill pill-rose';
}

function pillClassForRisk(risk: string): string {
  if (risk === 'low') return 'pill pill-emerald';
  if (risk === 'medium') return 'pill pill-amber';
  if (risk === 'high' || risk === 'critical') return 'pill pill-rose';
  return 'pill';
}

const root = document.getElementById('app');
if (!root) throw new Error('Missing #app mount');

const sim = new FederatedGatewaySimulator();
const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
let reducedMotion = motionQuery.matches;
let autoRotate = true;
let activeTab: ActiveTab = 'router';
let selectedServerId = sim.servers[0]?.id ?? 'builtin-core';
let rpcInputText = JSON.stringify(RPC_PRESETS[0]!.payload, null, 2);
let lastOutcome: ExecutionOutcome | null = null;
let auditVerifyStatus: string = 'Chain verified (genesis)';
let auditVerifyValid = true;
let edgeStatusText = 'Edge /api/health: idle';

root.innerHTML = `
  <div class="app-shell">
    <header class="topbar">
      <div class="brand">
        <div class="brand-mark">OL</div>
        <div>
          <h1 class="brand-title">
            OmniLoop-MCP
            <span class="pill pill-cyan">v2.0.0 · MCP 2024-11-05</span>
          </h1>
          <p class="brand-sub">Enterprise Federated MCP Gateway · JSON-RPC 2.0 Router · Security &amp; Resilience Control Plane</p>
        </div>
      </div>
      <div class="topbar-actions">
        <span id="edge-health-pill" class="pill">${esc(edgeStatusText)}</span>
        <button id="btn-ping-edge" class="btn btn-sm" type="button">Probe /api/health</button>
        <button id="btn-toggle-motion" class="btn btn-sm" type="button"></button>
        <a class="btn btn-sm" href="https://github.com/harinish45/OmniLoop-MCP" target="_blank" rel="noreferrer">GitHub ↗</a>
      </div>
    </header>

    <section class="kpi-strip" id="kpi-strip"></section>

    <main class="workspace-grid">
      <section class="panel">
        <div class="panel-header">
          <h2 class="panel-title">
            <span class="dot" style="color: var(--cyan)"></span>
            3D Host Telemetry Core &amp; Federated Topology
          </h2>
          <div style="display: flex; gap: 6px; flex-wrap: wrap;">
            <button id="btn-orbit-toggle" class="btn btn-sm" type="button">Auto-Orbit: On</button>
            <button id="btn-cam-reset" class="btn btn-sm" type="button">Reset Camera</button>
          </div>
        </div>
        <div class="topology-stage" id="topology-stage">
          <div class="hud-overlay-top">
            <div class="hud-badge">
              <strong>Core:</strong> <code>OmniLoopGateway</code> · Click node to inspect · Drag to orbit
            </div>
            <div class="hud-badge" id="hud-selected-badge">Selected: ${esc(selectedServerId)}</div>
          </div>
          <div class="hud-tooltip" id="topology-tooltip"></div>
          <div class="hud-overlay-bottom">
            <div class="hud-legend">
              <span><span class="dot" style="color: var(--emerald)"></span> CLOSED / Cache Hit</span>
              <span><span class="dot" style="color: var(--amber)"></span> HALF_OPEN / HITL</span>
              <span><span class="dot" style="color: var(--rose)"></span> OPEN / Blocked</span>
              <span><span class="dot" style="color: var(--cyan)"></span> Verified RPC</span>
            </div>
          </div>
        </div>
        <div class="server-quick-grid" id="server-quick-grid"></div>
      </section>

      <section class="panel">
        <div class="tabs" role="tablist">
          <button class="tab-btn active" data-tab="router" type="button">JSON-RPC Router</button>
          <button class="tab-btn" data-tab="servers" type="button">Servers &amp; Breakers</button>
          <button class="tab-btn" data-tab="policy" type="button">Policy &amp; Cache</button>
          <button class="tab-btn" data-tab="audit" type="button">Audit Log Stream</button>
        </div>
        <div class="tab-body" id="tab-body"></div>
      </section>
    </main>

    <footer class="footer">
      <span>OmniLoop-MCP Federated Control Plane · 12-Stage Security, Caching &amp; Verification Pipeline</span>
      <span>MIT License · Built by <a href="https://github.com/harinish45" target="_blank" rel="noreferrer">harinish45</a></span>
    </footer>
  </div>
`;

const kpiStrip = document.getElementById('kpi-strip')!;
const stageEl = document.getElementById('topology-stage')!;
const tooltipEl = document.getElementById('topology-tooltip')!;
const serverQuickGrid = document.getElementById('server-quick-grid')!;
const tabBody = document.getElementById('tab-body')!;
const hudSelectedBadge = document.getElementById('hud-selected-badge')!;
const edgeHealthPill = document.getElementById('edge-health-pill')!;
const btnToggleMotion = document.getElementById('btn-toggle-motion')!;
const btnOrbitToggle = document.getElementById('btn-orbit-toggle')!;

const topology = new Topology3DScene(
  stageEl,
  sim.servers,
  {
    onSelectServer(serverId) {
      selectedServerId = serverId;
      topology.syncServers(sim.servers, selectedServerId);
      renderQuickGrid();
      hudSelectedBadge.textContent = `Selected: ${selectedServerId}`;
      if (activeTab === 'servers') {
        renderTabBody();
      }
    },
    onHoverServer(serverId, x, y) {
      if (!serverId) {
        tooltipEl.classList.remove('visible');
        return;
      }
      const srv = sim.getServer(serverId);
      if (!srv) return;
      tooltipEl.innerHTML = `
        <div style="font-weight:700;margin-bottom:4px;display:flex;justify-content:space-between;gap:8px;">
          <span>${esc(srv.label)}</span>
          <span class="${pillClassForBreaker(srv.breakerState)}">${esc(srv.breakerState)}</span>
        </div>
        <div class="mono" style="font-size:11px;color:var(--text-muted)">id: ${esc(srv.id)}</div>
        <div class="mono" style="font-size:11px;color:var(--text-muted)">transport: ${esc(srv.transport)}</div>
        <div class="mono" style="font-size:11px;color:var(--text-muted)">latency: ${srv.latencyMs}ms · failures: ${srv.failureCount} · tools: ${srv.tools.length}</div>
      `;
      tooltipEl.style.left = `${Math.min(x + 14, stageEl.clientWidth - 230)}px`;
      tooltipEl.style.top = `${Math.max(12, Math.min(y + 14, stageEl.clientHeight - 105))}px`;
      tooltipEl.classList.add('visible');
    }
  },
  reducedMotion
);

function updateMotionButton(): void {
  btnToggleMotion.textContent = reducedMotion ? 'Motion: Reduced' : 'Motion: Full 3D';
}

motionQuery.addEventListener('change', (ev) => {
  reducedMotion = ev.matches;
  topology.setReducedMotion(reducedMotion);
  updateMotionButton();
});

btnToggleMotion.addEventListener('click', () => {
  reducedMotion = !reducedMotion;
  topology.setReducedMotion(reducedMotion);
  updateMotionButton();
});

btnOrbitToggle.addEventListener('click', () => {
  autoRotate = !autoRotate;
  topology.setAutoRotate(autoRotate);
  btnOrbitToggle.textContent = `Auto-Orbit: ${autoRotate ? 'On' : 'Off'}`;
});

document.getElementById('btn-cam-reset')!.addEventListener('click', () => {
  topology.resetCamera();
});

document.getElementById('btn-ping-edge')!.addEventListener('click', async () => {
  edgeHealthPill.textContent = 'Probing /api/health…';
  edgeHealthPill.className = 'pill pill-amber';
  try {
    const res = await fetch('/api/health');
    const data = (await res.json()) as { status?: string; version?: string; runtime?: { node?: string } };
    if (res.ok) {
      edgeHealthPill.textContent = `Edge OK · Node ${data.runtime?.node ?? '20+'}`;
      edgeHealthPill.className = 'pill pill-emerald';
      topology.spawnPacket('builtin-core', 'ok');
    } else {
      edgeHealthPill.textContent = `Edge HTTP ${res.status}`;
      edgeHealthPill.className = 'pill pill-rose';
    }
  } catch {
    edgeHealthPill.textContent = 'Local Sim Mode (no /api server)';
    edgeHealthPill.className = 'pill';
  }
});

document.querySelectorAll<HTMLButtonElement>('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const target = btn.dataset['tab'] as ActiveTab | undefined;
    if (!target) return;
    activeTab = target;
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
    renderTabBody();
  });
});

function renderKpis(): void {
  const healthyCount = sim.servers.filter((s) => s.breakerState === 'CLOSED').length;
  const openCount = sim.servers.filter((s) => s.breakerState === 'OPEN').length;
  const hitRate = sim.cacheLookups > 0 ? Math.round((sim.cacheHits / sim.cacheLookups) * 100) : 0;

  kpiStrip.innerHTML = `
    <div class="kpi-card">
      <span class="kpi-label">Federated Servers</span>
      <span class="kpi-value">${healthyCount}/${sim.servers.length}</span>
      <span class="kpi-hint">${openCount} breaker OPEN</span>
    </div>
    <div class="kpi-card">
      <span class="kpi-label">JSON-RPC Routed</span>
      <span class="kpi-value">${sim.totalCalls}</span>
      <span class="kpi-hint">${sim.blockedCalls} policy/breaker blocks</span>
    </div>
    <div class="kpi-card">
      <span class="kpi-label">Response Cache Hit</span>
      <span class="kpi-value">${hitRate}%</span>
      <span class="kpi-hint">${sim.cache.size} entries · ${sim.cacheHits} hits</span>
    </div>
    <div class="kpi-card">
      <span class="kpi-label">RBAC &amp; Guardrails</span>
      <span class="kpi-value">${esc(sim.policy.rbacRole.toUpperCase())}</span>
      <span class="kpi-hint">${sim.policy.sandboxGuard ? 'Sandbox ON' : 'Sandbox OFF'} · ${sim.policy.outputScrubber ? 'Scrubber ON' : 'Scrubber OFF'}</span>
    </div>
    <div class="kpi-card">
      <span class="kpi-label">Audit Chain</span>
      <span class="kpi-value">${sim.auditLog.length}</span>
      <span class="kpi-hint" style="color:${auditVerifyValid ? 'var(--emerald)' : 'var(--rose)'}">${esc(auditVerifyStatus)}</span>
    </div>
  `;
}

function renderQuickGrid(): void {
  serverQuickGrid.innerHTML = sim.servers
    .map(
      (srv) => `
      <button type="button" class="server-mini-card ${srv.id === selectedServerId ? 'selected' : ''}" data-select-server="${esc(srv.id)}">
        <div class="server-mini-head">
          <span>${esc(srv.id)}</span>
          <span class="${pillClassForBreaker(srv.breakerState)}" style="padding:2px 6px;font-size:10px">${esc(srv.breakerState)}</span>
        </div>
        <div class="server-mini-meta">
          <span>${esc(srv.transport)}</span>
          <span>${srv.latencyMs}ms · ${srv.tools.length} tools</span>
        </div>
      </button>
    `
    )
    .join('');

  serverQuickGrid.querySelectorAll<HTMLButtonElement>('[data-select-server]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset['selectServer'];
      if (!id) return;
      selectedServerId = id;
      topology.syncServers(sim.servers, selectedServerId);
      hudSelectedBadge.textContent = `Selected: ${selectedServerId}`;
      renderQuickGrid();
      if (activeTab === 'servers') renderTabBody();
    });
  });
}

async function runRpcPayload(): Promise<void> {
  const outcome = await sim.executeRpc(rpcInputText);
  lastOutcome = outcome;
  topology.syncServers(sim.servers, selectedServerId);
  topology.spawnPacket(outcome.targetServerId, outcome.outcomeKind);
  const verification = await sim.verifyAuditChain();
  auditVerifyValid = verification.valid;
  auditVerifyStatus = verification.valid
    ? `SHA-256 chain valid (${verification.checked})`
    : `TAMPER DETECTED @ #${verification.brokenAtIndex}`;
  renderKpis();
  renderQuickGrid();
  renderTabBody();
}

function loadToolIntoRouter(tool: McpToolSpec): void {
  rpcInputText = JSON.stringify(
    {
      jsonrpc: '2.0',
      id: Math.floor(Math.random() * 900) + 100,
      method: 'tools/call',
      params: {
        name: tool.namespacedName,
        arguments: tool.defaultArgs
      }
    },
    null,
    2
  );
  activeTab = 'router';
  document.querySelectorAll('.tab-btn').forEach((b) => {
    b.classList.toggle('active', b.getAttribute('data-tab') === 'router');
  });
  renderTabBody();
}

function renderRouterTab(): void {
  const responseText = lastOutcome
    ? JSON.stringify(lastOutcome.responseJson, null, 2)
    : '// Execute a JSON-RPC 2.0 request to inspect the 12-stage OmniLoop pipeline & signed response.';

  const stagesHtml = lastOutcome
    ? lastOutcome.stages
        .map(
          (st) => `
        <div class="stage-card status-${esc(st.status)}">
          <div class="stage-top">
            <span>STAGE ${esc(st.step)}</span>
            <span>${st.durationMs}ms</span>
          </div>
          <div class="stage-name">${esc(st.name)}</div>
          <div class="stage-detail" title="${esc(st.detail)}">${esc(st.detail)}</div>
        </div>
      `
        )
        .join('')
    : `<div class="stage-card"><div class="stage-top"><span>PIPELINE</span><span>IDLE</span></div><div class="stage-name">Ready</div><div class="stage-detail">Pick a preset or click Execute</div></div>`;

  tabBody.innerHTML = `
    <div>
      <div class="field-label">
        <span>Scenario Presets (12-Stage Gateway Pipeline)</span>
        <label style="display:flex;align-items:center;gap:6px;text-transform:none;font-weight:500;cursor:pointer;">
          <input id="chk-live-edge" type="checkbox" ${sim.policy.liveEdgeApi ? 'checked' : ''} />
          Route via live Vercel <code>/api/rpc</code>
        </label>
      </div>
      <div class="preset-row">
        ${RPC_PRESETS.map(
          (p) => `
          <button type="button" class="btn btn-sm" data-preset="${esc(p.id)}">
            ${esc(p.label)}
            <span class="pill" style="padding:1px 6px;font-size:10px">${esc(p.badge)}</span>
          </button>
        `
        ).join('')}
        <button type="button" class="btn btn-sm" id="btn-list-tools">tools/list</button>
      </div>
    </div>

    <div class="editor-grid">
      <div>
        <div class="field-label">
          <span>JSON-RPC 2.0 Request</span>
          <button type="button" class="btn btn-primary btn-sm" id="btn-exec-rpc">▶ Execute RPC</button>
        </div>
        <textarea id="rpc-textarea" class="code-input" spellcheck="false">${esc(rpcInputText)}</textarea>
      </div>
      <div>
        <div class="field-label">
          <span>Gateway Response ${lastOutcome ? `(${lastOutcome.durationMs}ms)` : ''}</span>
          <span class="mono" style="font-size:10px">${lastOutcome ? esc(lastOutcome.traceId) : ''}</span>
        </div>
        <pre class="code-output">${esc(responseText)}</pre>
      </div>
    </div>

    <div>
      <div class="field-label">
        <span>Pipeline Execution Trace</span>
        <span style="font-size:10px;text-transform:none">Auth → RBAC → Anomaly → Sandbox → HITL → Cache → Breaker → Scrub → Audit</span>
      </div>
      <div class="pipeline-grid">${stagesHtml}</div>
    </div>
  `;

  const textarea = document.getElementById('rpc-textarea') as HTMLTextAreaElement;
  textarea.addEventListener('input', () => {
    rpcInputText = textarea.value;
  });

  document.getElementById('chk-live-edge')!.addEventListener('change', (ev) => {
    sim.policy.liveEdgeApi = (ev.target as HTMLInputElement).checked;
  });

  document.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const preset = RPC_PRESETS.find((p) => p.id === btn.dataset['preset']);
      if (!preset) return;
      rpcInputText = JSON.stringify(preset.payload, null, 2);
      textarea.value = rpcInputText;
      void runRpcPayload();
    });
  });

  document.getElementById('btn-list-tools')!.addEventListener('click', () => {
    rpcInputText = JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'tools/list', params: {} }, null, 2);
    textarea.value = rpcInputText;
    void runRpcPayload();
  });

  document.getElementById('btn-exec-rpc')!.addEventListener('click', () => {
    void runRpcPayload();
  });
}

function renderServersTab(): void {
  const srv = sim.getServer(selectedServerId) ?? sim.servers[0]!;
  tabBody.innerHTML = `
    <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;padding:12px;background:var(--bg-code);border:1px solid var(--border);border-radius:10px;">
      <div>
        <div style="display:flex;align-items:center;gap:8px;">
          <strong style="font-size:15px">${esc(srv.label)}</strong>
          <span class="${pillClassForBreaker(srv.breakerState)}">${esc(srv.breakerState)}</span>
          <span class="pill">${esc(srv.transport)}</span>
        </div>
        <div class="mono" style="font-size:11px;color:var(--text-muted);margin-top:4px">${esc(srv.endpoint)}</div>
        <div class="mono" style="font-size:11px;color:var(--text-dim);margin-top:2px">
          Failures: ${srv.failureCount}/3 · Total trips: ${srv.totalTrips} · Avg latency: ${srv.latencyMs}ms
        </div>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:6px;">
        <button type="button" class="btn btn-sm" id="btn-srv-fail">Inject Failure</button>
        <button type="button" class="btn btn-sm btn-danger" id="btn-srv-trip">Trip Breaker (OPEN)</button>
        <button type="button" class="btn btn-sm" id="btn-srv-reset">Reset (CLOSED)</button>
      </div>
    </div>

    <div>
      <div class="field-label">
        <span>Registered Tools on "${esc(srv.id)}" (${srv.tools.length})</span>
        <span>Click "Load in Router" to invoke</span>
      </div>
      <div class="tool-list">
        ${srv.tools
          .map(
            (t) => `
          <div class="tool-row">
            <div style="min-width:0;flex:1;">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <code style="color:var(--cyan);font-weight:600">${esc(t.namespacedName)}</code>
                <span class="${pillClassForRisk(t.risk)}">${esc(t.risk.toUpperCase())}</span>
              </div>
              <div style="font-size:12px;color:var(--text-muted);margin-top:3px">${esc(t.description)}</div>
            </div>
            <button type="button" class="btn btn-sm btn-primary" data-load-tool="${esc(t.namespacedName)}">Load in Router</button>
          </div>
        `
          )
          .join('')}
      </div>
    </div>
  `;

  document.getElementById('btn-srv-fail')!.addEventListener('click', () => {
    sim.injectFailure(srv.id);
    topology.syncServers(sim.servers, selectedServerId);
    topology.spawnPacket(srv.id, 'error');
    renderKpis();
    renderQuickGrid();
    renderServersTab();
  });

  document.getElementById('btn-srv-trip')!.addEventListener('click', () => {
    sim.tripBreaker(srv.id);
    topology.syncServers(sim.servers, selectedServerId);
    topology.spawnPacket(srv.id, 'error');
    renderKpis();
    renderQuickGrid();
    renderServersTab();
  });

  document.getElementById('btn-srv-reset')!.addEventListener('click', () => {
    sim.resetBreaker(srv.id);
    topology.syncServers(sim.servers, selectedServerId);
    topology.spawnPacket(srv.id, 'ok');
    renderKpis();
    renderQuickGrid();
    renderServersTab();
  });

  tabBody.querySelectorAll<HTMLButtonElement>('[data-load-tool]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const name = btn.dataset['loadTool'];
      const tool = name ? sim.findTool(name) : undefined;
      if (tool) loadToolIntoRouter(tool);
    });
  });
}

function renderPolicyTab(): void {
  const cacheRows = Array.from(sim.cache.values());
  tabBody.innerHTML = `
    <div class="guard-grid">
      <div class="guard-card">
        <div>
          <div style="font-weight:600">RBAC Active Role</div>
          <div style="font-size:11px;color:var(--text-muted)">Controls low / medium / critical tool tiers</div>
        </div>
        <select id="sel-rbac-role" class="select-input">
          <option value="admin" ${sim.policy.rbacRole === 'admin' ? 'selected' : ''}>admin (all)</option>
          <option value="operator" ${sim.policy.rbacRole === 'operator' ? 'selected' : ''}>operator (no critical)</option>
          <option value="readonly" ${sim.policy.rbacRole === 'readonly' ? 'selected' : ''}>readonly (low only)</option>
        </select>
      </div>

      <div class="guard-card">
        <div>
          <div style="font-weight:600">Sandbox &amp; SSRF Guard</div>
          <div style="font-size:11px;color:var(--text-muted)">Blocks 169.254.x.x, localhost, ../ traversal</div>
        </div>
        <input id="tgl-sandbox" type="checkbox" ${sim.policy.sandboxGuard ? 'checked' : ''} />
      </div>

      <div class="guard-card">
        <div>
          <div style="font-weight:600">HITL Confirmation Gate</div>
          <div style="font-size:11px;color:var(--text-muted)">Requires _confirmToken on critical tools</div>
        </div>
        <input id="tgl-hitl" type="checkbox" ${sim.policy.hitlGate ? 'checked' : ''} />
      </div>

      <div class="guard-card">
        <div>
          <div style="font-weight:600">Prompt Injection Scrubber</div>
          <div style="font-size:11px;color:var(--text-muted)">Strips untrusted instruction overrides in outputs</div>
        </div>
        <input id="tgl-scrubber" type="checkbox" ${sim.policy.outputScrubber ? 'checked' : ''} />
      </div>

      <div class="guard-card">
        <div>
          <div style="font-weight:600">Response Cache (SHA-256)</div>
          <div style="font-size:11px;color:var(--text-muted)">TTL ${sim.policy.cacheTtlSeconds}s for low-risk read tools</div>
        </div>
        <div style="display:flex;align-items:center;gap:8px;">
          <input id="tgl-cache" type="checkbox" ${sim.policy.responseCache ? 'checked' : ''} />
          <button type="button" class="btn btn-sm" id="btn-clear-cache">Clear</button>
        </div>
      </div>

      <div class="guard-card">
        <div>
          <div style="font-weight:600">Circuit Breaker Threshold</div>
          <div style="font-size:11px;color:var(--text-muted)">3 failures → OPEN · 12s probe → HALF_OPEN</div>
        </div>
        <span class="pill pill-cyan">ACTIVE</span>
      </div>
    </div>

    <div>
      <div class="field-label">
        <span>Cached Responses (${cacheRows.length})</span>
        <span>Hits: ${sim.cacheHits} / Lookups: ${sim.cacheLookups}</span>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>Key</th><th>Tool</th><th>Server</th><th>Hits</th><th>TTL Left</th></tr>
          </thead>
          <tbody>
            ${
              cacheRows.length === 0
                ? '<tr><td colspan="5" style="color:var(--text-dim);text-align:center">No cached entries yet — execute a low-risk read preset twice.</td></tr>'
                : cacheRows
                    .map((c) => {
                      const ttlLeft = Math.max(0, Math.round((c.expiresAt - Date.now()) / 1000));
                      return `<tr>
                        <td class="mono">${esc(c.key.slice(0, 12))}…</td>
                        <td class="mono">${esc(c.toolName)}</td>
                        <td>${esc(c.serverId)}</td>
                        <td>${c.hits}</td>
                        <td>${ttlLeft}s</td>
                      </tr>`;
                    })
                    .join('')
            }
          </tbody>
        </table>
      </div>
    </div>
  `;

  document.getElementById('sel-rbac-role')!.addEventListener('change', (ev) => {
    sim.policy.rbacRole = (ev.target as HTMLSelectElement).value as RbacRole;
    renderKpis();
  });
  document.getElementById('tgl-sandbox')!.addEventListener('change', (ev) => {
    sim.policy.sandboxGuard = (ev.target as HTMLInputElement).checked;
    renderKpis();
  });
  document.getElementById('tgl-hitl')!.addEventListener('change', (ev) => {
    sim.policy.hitlGate = (ev.target as HTMLInputElement).checked;
    renderKpis();
  });
  document.getElementById('tgl-scrubber')!.addEventListener('change', (ev) => {
    sim.policy.outputScrubber = (ev.target as HTMLInputElement).checked;
    renderKpis();
  });
  document.getElementById('tgl-cache')!.addEventListener('change', (ev) => {
    sim.policy.responseCache = (ev.target as HTMLInputElement).checked;
    renderKpis();
  });
  document.getElementById('btn-clear-cache')!.addEventListener('click', () => {
    sim.clearCache();
    renderKpis();
    renderPolicyTab();
  });
}

function renderAuditTab(): void {
  const rows: AuditRecord[] = [...sim.auditLog].reverse();
  tabBody.innerHTML = `
    <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;">
      <span class="${auditVerifyValid ? 'pill pill-emerald' : 'pill pill-rose'}">${esc(auditVerifyStatus)}</span>
      <div style="display:flex;gap:6px;flex-wrap:wrap;">
        <button type="button" class="btn btn-sm btn-primary" id="btn-verify-chain">Verify SHA-256 Chain</button>
        <button type="button" class="btn btn-sm btn-danger" id="btn-tamper-chain">Simulate Tampering</button>
      </div>
    </div>
    <div class="table-wrap">
      <table>
        <thead>
          <tr><th>#</th><th>Tool</th><th>Server</th><th>Outcome</th><th>Duration</th><th>Chain Hash</th></tr>
        </thead>
        <tbody>
          ${
            rows.length === 0
              ? '<tr><td colspan="6" style="color:var(--text-dim);text-align:center">Audit trail empty — run an RPC call in the Router tab.</td></tr>'
              : rows
                  .map(
                    (a) => `
                <tr class="${a.tampered ? 'audit-row-tampered' : ''}">
                  <td class="mono">${a.index}</td>
                  <td class="mono">${esc(a.toolName)}</td>
                  <td>${esc(a.serverId)}</td>
                  <td>${esc(a.resultSummary)}</td>
                  <td class="mono">${a.durationMs}ms</td>
                  <td class="mono" title="prev=${esc(a.prevHash.slice(0, 12))}…">${esc(a.chainHash.slice(0, 14))}…</td>
                </tr>
              `
                  )
                  .join('')
          }
        </tbody>
      </table>
    </div>
  `;

  document.getElementById('btn-verify-chain')!.addEventListener('click', async () => {
    const res = await sim.verifyAuditChain();
    auditVerifyValid = res.valid;
    auditVerifyStatus = res.valid
      ? `SHA-256 chain valid (${res.checked} entries)`
      : `TAMPER DETECTED at entry #${res.brokenAtIndex}!`;
    renderKpis();
    renderAuditTab();
  });

  document.getElementById('btn-tamper-chain')!.addEventListener('click', async () => {
    if (!sim.simulateTamper()) {
      await runRpcPayload();
      sim.simulateTamper();
    }
    const res = await sim.verifyAuditChain();
    auditVerifyValid = res.valid;
    auditVerifyStatus = res.valid
      ? `SHA-256 chain valid (${res.checked})`
      : `TAMPER DETECTED at entry #${res.brokenAtIndex}!`;
    renderKpis();
    renderAuditTab();
  });
}

function renderTabBody(): void {
  if (activeTab === 'router') renderRouterTab();
  else if (activeTab === 'servers') renderServersTab();
  else if (activeTab === 'policy') renderPolicyTab();
  else renderAuditTab();
}

updateMotionButton();
renderKpis();
renderQuickGrid();
topology.syncServers(sim.servers, selectedServerId);
renderTabBody();
// Run an initial demonstration RPC call so the user immediately sees live pipeline telemetry & audit chain
void runRpcPayload();
