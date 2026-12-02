export function renderControlCenterHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Backant Control Center</title>
  <style>
    :root {
      --bg: #f6f7f9;
      --surface: #ffffff;
      --surface-muted: #f1f3f6;
      --border: #e3e6ec;
      --text: #111827;
      --muted: #6b7280;
      --accent: #4f46e5;
      --accent-soft: #eef2ff;
      --green: #059669;
      --green-bg: #ecfdf5;
      --green-border: #a7f3d0;
      --amber: #b45309;
      --amber-bg: #fffbeb;
      --amber-border: #fde68a;
      --sky: #0369a1;
      --sky-bg: #f0f9ff;
      --sky-border: #bae6fd;
      --red: #dc2626;
      --red-bg: #fef2f2;
      --radius: 12px;
      --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      --sans: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: var(--sans);
      background: var(--bg);
      color: var(--text);
      -webkit-font-smoothing: antialiased;
    }
    header {
      position: sticky;
      top: 0;
      z-index: 20;
      background: rgba(255, 255, 255, 0.92);
      backdrop-filter: blur(10px);
      border-bottom: 1px solid var(--border);
    }
    .header-inner, main {
      max-width: 1200px;
      margin: 0 auto;
      padding: 0 20px;
    }
    .header-inner {
      height: 60px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 10px;
      font-weight: 700;
      font-size: 15px;
      letter-spacing: -0.01em;
    }
    .brand-mark {
      width: 28px;
      height: 28px;
      border-radius: 8px;
      background: linear-gradient(135deg, #4f46e5, #7c3aed);
      color: #fff;
      display: grid;
      place-items: center;
      font-size: 13px;
      font-weight: 800;
    }
    .brand-sub {
      font-size: 11px;
      font-weight: 600;
      color: var(--muted);
      background: var(--surface-muted);
      border: 1px solid var(--border);
      padding: 2px 8px;
      border-radius: 999px;
    }
    .actions {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    button, .btn {
      font-family: var(--sans);
      font-size: 12px;
      font-weight: 600;
      border-radius: 8px;
      padding: 7px 12px;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--text);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      text-decoration: none;
      transition: background 0.12s, border-color 0.12s;
    }
    button:hover, .btn:hover { background: var(--surface-muted); }
    button:disabled { opacity: 0.5; cursor: not-allowed; }
    .btn-primary {
      background: var(--accent);
      border-color: var(--accent);
      color: #fff;
    }
    .btn-primary:hover { background: #4338ca; }
    .btn-sm { padding: 4px 9px; font-size: 11px; border-radius: 6px; }
    .btn-danger { color: var(--red); }
    main { padding-top: 24px; padding-bottom: 48px; }
    .section-title {
      font-size: 12px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--muted);
      margin: 0 0 12px;
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    .targets-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(290px, 1fr));
      gap: 12px;
      margin-bottom: 24px;
    }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 16px;
    }
    .card-top {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 10px;
      margin-bottom: 10px;
    }
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 700;
      border: 1px solid var(--border);
      background: var(--surface-muted);
      color: var(--text);
    }
    .pill-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--muted); }
    .pill-cloud { background: var(--green-bg); color: var(--green); border-color: var(--green-border); }
    .pill-cloud .pill-dot { background: var(--green); }
    .pill-staging { background: var(--amber-bg); color: var(--amber); border-color: var(--amber-border); }
    .pill-staging .pill-dot { background: var(--amber); }
    .pill-local { background: var(--sky-bg); color: var(--sky); border-color: var(--sky-border); }
    .pill-local .pill-dot { background: var(--sky); }
    .pill-err { background: var(--red-bg); color: var(--red); border-color: #fecaca; }
    .pill-err .pill-dot { background: var(--red); }
    .mono {
      font-family: var(--mono);
      font-size: 11px;
      color: var(--muted);
      word-break: break-all;
    }
    .meta-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 12px;
      color: var(--muted);
      margin-top: 6px;
    }
    .email-text {
      font-size: 14px;
      font-weight: 600;
      color: var(--text);
      margin: 2px 0 4px;
      word-break: break-all;
    }
    .tabs-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 14px;
    }
    .tabs {
      display: inline-flex;
      background: var(--surface-muted);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 3px;
      gap: 2px;
    }
    .tab-btn {
      border: none;
      background: transparent;
      color: var(--muted);
      padding: 6px 12px;
      border-radius: 7px;
      font-size: 12px;
      font-weight: 600;
    }
    .tab-btn.active {
      background: var(--surface);
      color: var(--text);
      box-shadow: 0 1px 2px rgba(0,0,0,0.06);
    }
    .search-input {
      height: 34px;
      padding: 0 12px;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--surface);
      font-size: 13px;
      min-width: 240px;
      outline: none;
    }
    .search-input:focus { border-color: var(--accent); }
    .projects-list { display: flex; flex-direction: column; gap: 12px; }
    .project-head {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 10px;
    }
    .project-name {
      font-size: 16px;
      font-weight: 700;
      margin: 0;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .counts {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin: 8px 0 12px;
    }
    .count-chip {
      font-size: 11px;
      font-weight: 600;
      color: #374151;
      background: var(--surface-muted);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 2px 8px;
    }
    .target-rows {
      display: flex;
      flex-direction: column;
      gap: 8px;
      border-top: 1px solid var(--border);
      padding-top: 10px;
    }
    .target-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      background: var(--bg);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 8px 12px;
    }
    .target-row-left {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }
    .servers-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(310px, 1fr));
      gap: 12px;
    }
    .empty {
      text-align: center;
      padding: 40px 20px;
      color: var(--muted);
      background: var(--surface);
      border: 1px dashed var(--border);
      border-radius: var(--radius);
      font-size: 13px;
    }
    .toast {
      position: fixed;
      right: 20px;
      bottom: 20px;
      background: #111827;
      color: #fff;
      padding: 9px 14px;
      border-radius: 9px;
      font-size: 12px;
      font-weight: 600;
      box-shadow: 0 10px 30px rgba(0,0,0,0.2);
      opacity: 0;
      transform: translateY(8px);
      pointer-events: none;
      transition: opacity 0.16s, transform 0.16s;
      z-index: 50;
    }
    .toast.show { opacity: 1; transform: translateY(0); }
    .modal-backdrop {
      position: fixed;
      inset: 0;
      background: rgba(17, 24, 39, 0.35);
      display: none;
      align-items: center;
      justify-content: center;
      padding: 16px;
      z-index: 40;
    }
    .modal-backdrop.open { display: flex; }
    .modal {
      background: var(--surface);
      border-radius: 14px;
      border: 1px solid var(--border);
      width: 100%;
      max-width: 500px;
      padding: 18px;
      box-shadow: 0 20px 50px rgba(0,0,0,0.18);
    }
    .modal h3 { margin: 0 0 6px; font-size: 15px; }
    .modal p { margin: 0 0 12px; font-size: 12px; color: var(--muted); }
    .modal input {
      width: 100%;
      height: 38px;
      padding: 0 12px;
      border: 1px solid var(--border);
      border-radius: 8px;
      font-size: 13px;
      font-family: var(--mono);
      margin-bottom: 12px;
    }
    .modal-actions { display: flex; justify-content: flex-end; gap: 8px; }
    .validate-box {
      margin-top: 8px;
      padding: 8px 10px;
      border-radius: 8px;
      font-family: var(--mono);
      font-size: 11px;
      white-space: pre-wrap;
      background: var(--surface-muted);
      border: 1px solid var(--border);
    }
    .validate-box.ok { background: var(--green-bg); border-color: var(--green-border); color: #065f46; }
    .validate-box.fail { background: var(--red-bg); border-color: #fecaca; color: #991b1b; }
  </style>
</head>
<body>
  <header>
    <div class="header-inner">
      <div class="brand">
        <div class="brand-mark">B</div>
        <span>Backant Control Center</span>
        <span class="brand-sub" id="updatedAt">Local</span>
      </div>
      <div class="actions">
        <button type="button" id="updateBadge" class="pill pill-staging" style="display:none;cursor:pointer" title="Click to copy upgrade command"></button>
        <button type="button" id="scanBtn">Scan / Add Folder</button>
        <button type="button" class="btn-primary" id="refreshBtn">Refresh</button>
      </div>
    </div>
  </header>

  <main>
    <div class="section-title">
      <span>Accounts &amp; Targets</span>
      <span class="mono" id="hostHint">127.0.0.1</span>
    </div>
    <section class="targets-grid" id="targetsGrid"></section>

    <div class="tabs-bar">
      <div class="tabs" role="tablist">
        <button type="button" class="tab-btn active" data-tab="projects">Local Projects (<span id="projectsCount">0</span>)</button>
        <button type="button" class="tab-btn" data-tab="servers">All Remote Servers (<span id="serversCount">0</span>)</button>
        <button type="button" class="tab-btn" data-tab="processes">Running Local Processes (<span id="processesCount">0</span>)</button>
      </div>
      <input type="search" class="search-input" id="searchInput" placeholder="Filter by project, server ID, account..." />
    </div>

    <section id="tabContent"></section>
  </main>

  <div class="modal-backdrop" id="scanModal">
    <div class="modal">
      <h3>Register or Scan a Folder</h3>
      <p>Enter a single Backant project path or a workspace directory (e.g. ~/Desktop/my-projects) to discover all projects containing <code>bestudio.config.json</code>.</p>
      <input type="text" id="scanPathInput" placeholder="/Users/.../my-projects" />
      <div class="modal-actions">
        <button type="button" id="cancelScanBtn">Cancel</button>
        <button type="button" class="btn-primary" id="confirmScanBtn">Scan &amp; Register</button>
      </div>
    </div>
  </div>

  <div class="toast" id="toast"></div>

  <script>
    const state = {
      data: null,
      tab: "projects",
      query: "",
      validationResults: {},
    };

    const $ = (id) => document.getElementById(id);

    function esc(str) {
      return String(str ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    }

    function showToast(msg) {
      const el = $("toast");
      el.textContent = msg;
      el.classList.add("show");
      clearTimeout(showToast._t);
      showToast._t = setTimeout(() => el.classList.remove("show"), 2000);
    }

    async function copyText(text, label) {
      try {
        await navigator.clipboard.writeText(text);
        showToast((label || "Copied") + ": " + text);
      } catch {
        showToast("Copy failed");
      }
    }

    function targetClass(target) {
      if (target === "cloud") return "pill-cloud";
      if (target === "staging") return "pill-staging";
      if (target === "local") return "pill-local";
      return "";
    }

    function fmtDate(iso) {
      if (!iso) return "—";
      try {
        return new Date(iso).toLocaleString();
      } catch {
        return iso;
      }
    }

    async function loadOverview(forceRefresh = false) {
      $("refreshBtn").disabled = true;
      $("refreshBtn").textContent = "Refreshing...";
      try {
        const res = await fetch(forceRefresh ? "/api/refresh" : "/api/overview", {
          method: forceRefresh ? "POST" : "GET",
        });
        state.data = await res.json();
        render();
      } catch (err) {
        showToast("Failed to load overview");
      } finally {
        $("refreshBtn").disabled = false;
        $("refreshBtn").textContent = "Refresh";
      }
    }

    function renderTargets() {
      const targets = state.data?.targets || [];
      $("targetsGrid").innerHTML = targets.map((t) => {
        const statusPill = !t.loggedIn
          ? '<span class="pill">Not logged in</span>'
          : t.status === "online"
            ? '<span class="pill ' + targetClass(t.target) + '"><span class="pill-dot"></span>Online</span>'
            : '<span class="pill pill-err"><span class="pill-dot"></span>' + esc(t.status) + '</span>';

        const accountBlock = t.loggedIn
          ? '<div class="email-text">' + esc(t.email || ("User " + (t.userId || "").slice(0, 10) + "…")) + '</div>'
            + '<div class="mono">userId: ' + esc(t.userId || "—") + '</div>'
          : '<div class="email-text" style="color:var(--muted)">No saved session</div>'
            + '<div class="mono">' + esc(t.loginHint || "") + '</div>';

        const actions = [];
        if (t.dashboardUrl) {
          actions.push('<a class="btn btn-sm" href="' + esc(t.dashboardUrl) + '" target="_blank" rel="noopener">Open Dashboard ↗</a>');
        }
        if (t.userId) {
          actions.push('<button type="button" class="btn-sm" data-copy="' + esc(t.userId) + '" data-label="User ID">Copy User ID</button>');
        }

        return '<div class="card">'
          + '<div class="card-top">'
          + '  <div><span class="pill ' + targetClass(t.target) + '"><span class="pill-dot"></span>' + esc(t.label) + '</span></div>'
          + '  ' + statusPill
          + '</div>'
          + accountBlock
          + '<div class="meta-row">'
          + '  <span class="mono">' + esc(t.apiUrl) + '</span>'
          + '  <strong>' + (t.serverCount ?? 0) + ' server(s)</strong>'
          + '</div>'
          + (t.statusDetail && t.loggedIn ? '<div class="meta-row" style="color:var(--red)">' + esc(t.statusDetail) + '</div>' : '')
          + '<div class="actions" style="margin-top:12px">' + actions.join("") + '</div>'
          + '</div>';
      }).join("");
    }

    function renderProjects() {
      const q = state.query.trim().toLowerCase();
      const projects = (state.data?.projects || []).filter((p) => {
        if (!q) return true;
        const hay = [
          p.name,
          p.path,
          ...(p.targets || []).flatMap((t) => [t.target, t.serverId, t.email, t.userId]),
        ].join(" ").toLowerCase();
        return hay.includes(q);
      });

      if (!projects.length) {
        return '<div class="empty">No registered local Backant projects match your filter. Click <strong>Scan / Add Folder</strong> to discover projects on your machine.</div>';
      }

      return '<div class="projects-list">' + projects.map((p) => {
        const authChip = p.applicationAuth?.enabled
          ? '<span class="pill pill-cloud">auth: ' + esc(p.applicationAuth.template || "enabled") + '</span>'
          : '<span class="pill">auth: off</span>';

        const runningChips = (p.runningProcesses || []).map((proc) =>
          '<a class="pill pill-local" style="text-decoration:none" href="http://localhost:' + esc(proc.port) + '" target="_blank" rel="noopener"><span class="pill-dot"></span>:' + esc(proc.port) + ' ' + esc(proc.label) + ' ↗</a>'
        ).join("");

        const targetRows = (p.targets || []).length
          ? p.targets.map((t) => {
              const acct = t.email || (t.userId ? "user " + t.userId.slice(0, 8) + "…" : "unknown account");
              const remoteBadge = t.remoteConfirmed
                ? '<span class="pill pill-cloud">Live</span>'
                : t.remoteMissing
                  ? '<span class="pill pill-err">Not found on target</span>'
                  : '';
              return '<div class="target-row">'
                + '<div class="target-row-left">'
                + '  <span class="pill ' + targetClass(t.target) + '"><span class="pill-dot"></span>' + esc(t.label) + '</span>'
                + '  ' + remoteBadge
                + '  <span style="font-size:12px;font-weight:600">' + esc(acct) + '</span>'
                + (t.serverId ? '  <span class="mono">' + esc(t.serverId) + '</span>' : '')
                + (t.env ? '  <span class="count-chip">env: ' + esc(t.env) + '</span>' : '')
                + '</div>'
                + '<div class="actions">'
                + (t.serverId ? '<button type="button" class="btn-sm" data-copy="' + esc(t.serverId) + '" data-label="Server ID">Copy ID</button>' : '')
                + (t.detailsUrl ? '<a class="btn btn-sm" href="' + esc(t.detailsUrl) + '" target="_blank" rel="noopener">Dashboard ↗</a>' : '')
                + (t.studioUrl ? '<a class="btn btn-sm btn-primary" href="' + esc(t.studioUrl) + '" target="_blank" rel="noopener">Open Studio ↗</a>' : '')
                + '</div>'
                + '</div>';
            }).join("")
          : '<div class="mono" style="padding:4px 0">Not pushed to any target yet. Run <code>backant push</code> or <code>backant push --staging</code> inside this folder.</div>';

        const val = state.validationResults[p.path];
        const valBox = val
          ? '<div class="validate-box ' + (val.ok ? "ok" : "fail") + '">' + esc(val.output || (val.ok ? "Validation passed" : "Validation failed")) + '</div>'
          : '';

        return '<div class="card">'
          + '<div class="project-head">'
          + '  <div>'
          + '    <h3 class="project-name">' + esc(p.name) + ' ' + authChip + ' ' + runningChips + '</h3>'
          + '    <div class="mono" style="margin-top:4px">' + esc(p.path) + '</div>'
          + '  </div>'
          + '  <div class="actions">'
          + '    <button type="button" class="btn-sm" data-copy="' + esc(p.path) + '" data-label="Path">Copy Path</button>'
          + '    <button type="button" class="btn-sm" data-validate="' + esc(p.path) + '">Validate</button>'
          + '    <button type="button" class="btn-sm btn-danger" data-remove="' + esc(p.path) + '">Forget</button>'
          + '  </div>'
          + '</div>'
          + '<div class="counts">'
          + '  <span class="count-chip">' + (p.counts?.routes || 0) + ' routes</span>'
          + '  <span class="count-chip">' + (p.counts?.models || 0) + ' models</span>'
          + '  <span class="count-chip">' + (p.counts?.flows || 0) + ' flows</span>'
          + '  <span class="count-chip">' + (p.counts?.jobs || 0) + ' jobs</span>'
          + '  <span class="count-chip">' + (p.counts?.services || 0) + ' services</span>'
          + '</div>'
          + '<div class="target-rows">' + targetRows + '</div>'
          + valBox
          + '</div>';
      }).join("") + '</div>';
    }

    function renderServers() {
      const q = state.query.trim().toLowerCase();
      const servers = (state.data?.remoteServers || []).filter((s) => {
        if (!q) return true;
        return [s.name, s.id, s.target, s.label, s.email, s.ownerId, s.localProjectPath]
          .join(" ")
          .toLowerCase()
          .includes(q);
      });

      if (!servers.length) {
        return '<div class="empty">No remote servers found across your signed-in targets.</div>';
      }

      return '<div class="servers-grid">' + servers.map((s) => {
        return '<div class="card">'
          + '<div class="card-top">'
          + '  <div>'
          + '    <div style="font-size:15px;font-weight:700">' + esc(s.name) + '</div>'
          + '    <div class="mono" style="margin-top:2px">' + esc(s.id) + '</div>'
          + '  </div>'
          + '  <span class="pill ' + targetClass(s.target) + '"><span class="pill-dot"></span>' + esc(s.label) + '</span>'
          + '</div>'
          + '<div class="meta-row"><span>Account</span><strong>' + esc(s.email || s.ownerId || "—") + '</strong></div>'
          + '<div class="meta-row"><span>Created</span><span>' + esc(fmtDate(s.createdAt)) + '</span></div>'
          + (s.localProjectPath
              ? '<div class="meta-row"><span>Local Folder</span><span class="mono" title="' + esc(s.localProjectPath) + '">' + esc(s.localProjectPath.split("/").slice(-2).join("/")) + '</span></div>'
              : '<div class="meta-row"><span>Local Folder</span><span style="color:var(--muted)">Not linked locally</span></div>')
          + '<div class="actions" style="margin-top:12px">'
          + '  <button type="button" class="btn-sm" data-copy="' + esc(s.id) + '" data-label="Server ID">Copy ID</button>'
          + '  <a class="btn btn-sm" href="' + esc(s.detailsUrl) + '" target="_blank" rel="noopener">Details ↗</a>'
          + '  <a class="btn btn-sm btn-primary" href="' + esc(s.studioUrl) + '" target="_blank" rel="noopener">Open Studio ↗</a>'
          + '</div>'
          + '</div>';
      }).join("") + '</div>';
    }

    function renderProcesses() {
      const q = state.query.trim().toLowerCase();
      const procs = (state.data?.runningProcesses || []).filter((p) => {
        if (!q) return true;
        return [p.port, p.label, p.command, p.cwd, p.matchedProjectName].join(" ").toLowerCase().includes(q);
      });

      if (!procs.length) {
        return '<div class="empty">No local Node / Vite / Next / Backant dev servers detected right now.</div>';
      }

      return '<div class="projects-list">' + procs.map((p) => {
        return '<div class="card">'
          + '<div class="card-top">'
          + '  <div>'
          + '    <div style="display:flex;align-items:center;gap:8px">'
          + '      <span class="pill pill-local"><span class="pill-dot"></span>Port ' + esc(p.port) + '</span>'
          + '      <strong>' + esc(p.label) + '</strong>'
          + (p.matchedProjectName ? ' <span class="pill pill-cloud">Project: ' + esc(p.matchedProjectName) + '</span>' : '')
          + '    </div>'
          + '    <div class="mono" style="margin-top:6px">' + esc(p.cwd || p.command) + '</div>'
          + '  </div>'
          + '  <div class="actions">'
          + '    <a class="btn btn-sm btn-primary" href="http://localhost:' + esc(p.port) + '" target="_blank" rel="noopener">Open localhost:' + esc(p.port) + ' ↗</a>'
          + '  </div>'
          + '</div>'
          + '<div class="mono" style="opacity:0.75">PID ' + esc(p.pid) + ' · ' + esc(p.command) + '</div>'
          + '</div>';
      }).join("") + '</div>';
    }

    function render() {
      if (!state.data) return;
      const cli = state.data.cli;
      const verLabel = cli?.currentVersion ? "v" + cli.currentVersion + " · " : "";
      $("updatedAt").textContent = verLabel + "Updated " + new Date(state.data.generatedAt).toLocaleTimeString();
      const updateBadge = $("updateBadge");
      if (cli?.updateAvailable && cli?.latestVersion) {
        updateBadge.style.display = "inline-flex";
        updateBadge.textContent = "Update v" + cli.latestVersion + " available";
      } else {
        updateBadge.style.display = "none";
      }
      $("hostHint").textContent = location.host;
      $("projectsCount").textContent = String((state.data.projects || []).length);
      $("serversCount").textContent = String((state.data.remoteServers || []).length);
      $("processesCount").textContent = String((state.data.runningProcesses || []).length);

      renderTargets();

      if (state.tab === "projects") $("tabContent").innerHTML = renderProjects();
      else if (state.tab === "servers") $("tabContent").innerHTML = renderServers();
      else $("tabContent").innerHTML = renderProcesses();
    }

    document.addEventListener("click", async (e) => {
      const target = e.target.closest("[data-tab],[data-copy],[data-validate],[data-remove]");
      if (!target) return;

      if (target.dataset.tab) {
        state.tab = target.dataset.tab;
        document.querySelectorAll(".tab-btn").forEach((b) =>
          b.classList.toggle("active", b.dataset.tab === state.tab)
        );
        render();
        return;
      }

      if (target.dataset.copy) {
        await copyText(target.dataset.copy, target.dataset.label);
        return;
      }

      if (target.dataset.validate) {
        const projectPath = target.dataset.validate;
        target.disabled = true;
        target.textContent = "Validating...";
        try {
          const res = await fetch("/api/projects/validate", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ path: projectPath }),
          });
          const body = await res.json();
          state.validationResults[projectPath] = body;
          showToast(body.ok ? "Validation passed" : "Validation failed");
          render();
        } catch {
          showToast("Validation request failed");
        }
        return;
      }

      if (target.dataset.remove) {
        const projectPath = target.dataset.remove;
        await fetch("/api/projects", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path: projectPath }),
        });
        showToast("Removed from Control Center");
        await loadOverview(false);
      }
    });

    $("searchInput").addEventListener("input", (e) => {
      state.query = e.target.value;
      render();
    });

    $("refreshBtn").addEventListener("click", () => loadOverview(true));
    $("updateBadge").addEventListener("click", () => copyText("backant upgrade", "Run in terminal"));

    $("scanBtn").addEventListener("click", () => {
      $("scanPathInput").value = state.data?.defaultScanDir || "";
      $("scanModal").classList.add("open");
      $("scanPathInput").focus();
    });
    $("cancelScanBtn").addEventListener("click", () => $("scanModal").classList.remove("open"));
    $("scanModal").addEventListener("click", (e) => {
      if (e.target === $("scanModal")) $("scanModal").classList.remove("open");
    });
    $("confirmScanBtn").addEventListener("click", async () => {
      const dir = $("scanPathInput").value.trim();
      if (!dir) return;
      $("confirmScanBtn").disabled = true;
      $("confirmScanBtn").textContent = "Scanning...";
      try {
        const res = await fetch("/api/projects/register", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path: dir }),
        });
        const body = await res.json();
        if (!res.ok || !body.ok) {
          showToast(body.error || "Scan failed");
        } else {
          showToast("Registered " + (body.count || 0) + " project(s)");
          $("scanModal").classList.remove("open");
          await loadOverview(false);
        }
      } finally {
        $("confirmScanBtn").disabled = false;
        $("confirmScanBtn").textContent = "Scan & Register";
      }
    });

    loadOverview(false);
  </script>
</body>
</html>`;
}
