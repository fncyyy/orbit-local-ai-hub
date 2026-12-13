const icons = {
  orbit: '<ellipse cx="12" cy="12" rx="10" ry="5" transform="rotate(-35 12 12)"/><circle cx="12" cy="12" r="2.4"/>',
  overview: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  models: '<path d="m12 3 9 5-9 5-9-5zM3 12l9 5 9-5M3 16l9 5 9-5"/>',
  inference: '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 1v5m6-5v5M9 18v5m6-5v5M1 9h5m-5 6h5m12-6h5m-5 6h5"/><path d="M10 10h4v4h-4z"/>',
  benchmarks: '<path d="M9 3h6m-5 0v7l-6 9a1.3 1.3 0 0 0 1 2h14a1.3 1.3 0 0 0 1-2l-6-9V3M7 16h10"/>',
  services: '<rect x="3" y="3" width="18" height="7" rx="2"/><rect x="3" y="14" width="18" height="7" rx="2"/><path d="M7 6.5h.1m-.1 11h.1m4-11h6m-6 11h6"/>',
  settings: '<path d="m12 3 2 3 3-.3 1.5 2.6-1.4 2.7 1.4 2.7-1.5 2.6-3-.3-2 3-2-3-3 .3-1.5-2.6 1.4-2.7-1.4-2.7L7 5.7l3 .3z"/><circle cx="12" cy="11" r="3"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
  arrow: '<path d="M5 12h14m-5-5 5 5-5 5"/>',
  chevron: '<path d="m9 5 7 7-7 7"/>',
  play: '<path d="m8 4 12 8-12 8z"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  restart: '<path d="M20 7a9 9 0 1 0 1 7M20 3v5h-5"/>',
  plus: '<path d="M12 4v16M4 12h16"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  moon: '<path d="M20.5 14A9 9 0 0 1 10 3.5 9 9 0 1 0 20.5 14z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 1v2m0 18v2M1 12h2m18 0h2M4.2 4.2l1.4 1.4m12.8 12.8 1.4 1.4M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  folder: '<path d="M3 7V4h6l3 3h9v13H3z"/>',
  link: '<path d="m10 14 4-4m-6 7-1 1a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0m2 2 1-1a4 4 0 0 1 6 6l-4 4a4 4 0 0 1-6 0"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>',
  chart: '<path d="M4 3v17h17M8 15l4-5 4 2 5-7"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/>',
  star: '<path d="m12 3 2.8 5.6 6.2.9-4.5 4.4 1.1 6.2L12 17.2l-5.6 2.9 1.1-6.2L3 9.5l6.2-.9z"/>',
};
const icon = (name, className = '') => `<svg class="icon ${className}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name] || icons.models}</svg>`;
const models = [
  { id: 'qwen', name: 'Qwen3.8', full: 'Qwen3.8 27B', subtitle: 'HauhauCS Uncensored', params: '27B', quant: 'Q2_K_P', size: '10.7 GB', context: '131,072', architecture: 'Qwen', speed: '61.8', badge: 'Q', color: 'teal', file: 'Qwen3.8-27B-Uncensored-Q2_K_P.gguf' },
  { id: 'gemma', name: 'Gemma 4', full: 'Gemma 4 26B', subtitle: 'HauhauCS Balanced', params: '26B', quant: 'Q4_K_M', size: '15.6 GB', context: '32,768', architecture: 'Gemma', speed: '42.6', badge: 'G', color: 'blue', file: 'Gemma4-26B-A4B-Q4_K_M.gguf' },
  { id: 'lfm', name: 'LFM', full: 'LFM 2.5', subtitle: 'Liquid AI', params: '2.6B', quant: 'Q6_K', size: '2.2 GB', context: '32,768', architecture: 'LFM', speed: '146.2', badge: 'L', color: 'clay', file: 'lfm-Q6_K.gguf' },
  { id: 'qwen35', name: 'Qwen3.6', full: 'Qwen3.6 35B', subtitle: 'A3B Uncensored', params: '35B', quant: 'Q4_K_M', size: '19.7 GB', context: '32,768', architecture: 'Qwen', speed: '57.2', badge: 'Q', color: 'lilac', file: 'Qwen3.6-35B-A3B-Q4_K_M.gguf' },
  { id: 'bonsai', name: 'Bonsai 2', full: 'Bonsai 2 27B', subtitle: 'Ternary model', params: '27B', quant: 'Ternary', size: '5.4 GB', context: '32,768', architecture: 'Bonsai', speed: '88.4', badge: 'B', color: 'sage', file: 'Bonsai2-27B-ternary.gguf' },
];
const navItems = ['Overview', 'Models', 'Inference', 'Benchmarks', 'Services', 'Settings'];
const concepts = {
  relay: { name: 'Relay', caption: 'An operator’s desk. Session on the left, hardware on the right.', mode: 'dark', page: 'Overview' },
  workbench: { name: 'Workbench', caption: 'A file-first workspace. Select a model, inspect it, then launch.', mode: 'light', page: 'Models' },
  session: { name: 'Session', caption: 'A calmer view of the model, its context, and what happened around it.', mode: 'dark', page: 'Overview' },
};
const requested = new URLSearchParams(location.search).get('concept');
const state = { concept: Object.hasOwn(concepts, requested) ? requested : 'relay', page: 'Overview', selected: 'qwen', active: 'qwen', running: true, range: '1 min', filter: '', modelFilter: 'All models', mode: 'dark', queue: false };
state.page = concepts[state.concept].page;
state.mode = concepts[state.concept].mode;
const app = document.querySelector('#app');
const dialog = document.querySelector('#configuration');
const selected = () => models.find(m => m.id === state.selected);
const activeModel = () => models.find(m => m.id === state.active);
const badge = m => `<span class="model-mark ${m.color}">${m.badge}<span class="mark-dot"></span></span>`;
const status = () => `<span class="status ${state.running ? '' : 'idle'}"><i></i>${state.running ? 'Running' : 'Stopped'}</span>`;
const button = (label, action, ico, cls = '') => `<button class="button ${cls}" data-action="${action}">${ico ? icon(ico) : ''}${label}</button>`;
const pageLink = (name, compact = false) => `<button class="nav-link ${state.page === name ? 'active' : ''}" data-page="${name}" ${state.page === name ? 'aria-current="page"' : ''} title="${name}">${icon(name.toLowerCase())}<span${compact ? ' class="sr-only"' : ''}>${name}</span></button>`;
const brand = () => `<a class="brand" href="?concept=${state.concept}" aria-label="Orbit design preview">${icon('orbit')}<span>orbit<span class="brand-sub">Local intelligence</span></span></a>`;
const host = () => `<div class="host"><span class="host-symbol">${icon('services')}</span><span><b>orbit-host</b><small>Ubuntu via Tailscale</small></span></div>`;
const footer = () => `<footer class="concept-caption"><b>${concepts[state.concept].name}</b><span>${concepts[state.concept].caption}</span><span>Independent visual study</span></footer>`;
const actionBar = () => `<div class="action-row">${button('Configure launch', 'configure', 'inference', 'primary')}${button(state.running ? 'Stop server' : 'Start server', 'toggle-server', state.running ? 'pause' : 'play')}${button('Restart', 'restart', 'restart', 'quiet')}</div>`;

function graph(small = false, color = '') {
  const points = state.range === '1 min' ? '0,80 14,74 28,80 40,70 55,73 68,52 80,53 92,56 106,47 120,50 132,36 148,42 160,36 175,40 188,30 204,33 218,26 235,30 250,23 266,31 278,25 294,22 307,31 320,27 335,19 350,27 363,20 380,24 394,17 412,23 427,21 440,16 455,20 470,14 487,22 500,18' : '0,89 18,88 35,75 52,73 72,76 90,68 112,65 135,71 151,55 171,54 192,65 211,44 234,51 258,34 280,42 300,34 322,29 342,36 363,24 381,31 402,22 420,26 443,22 462,17 481,24 500,18';
  return `<svg class="throughput-chart ${small ? 'small-chart' : ''} ${color}" viewBox="0 0 500 112" preserveAspectRatio="none" role="img" aria-label="Illustrative generation speed over ${state.range}"><path class="grid" d="M0 25H500M0 55H500M0 85H500"/><polygon class="chart-fill" points="${points} 500,112 0,112"/><polyline class="trace" points="${points}"/><circle class="last-point" cx="500" cy="18" r="3"/></svg>`;
}

function telemetry() {
  return `<section class="hardware"><div class="section-heading"><h2>Hardware</h2><span>Sample readings</span></div>
    <div class="hardware-feature"><div class="hardware-title">${icon('inference')}<span>NVIDIA RTX 3090</span><b>52 °C</b></div><div class="hardware-reading"><strong>19.2 <small>/ 24 GB</small></strong><span>GPU memory</span></div><div class="memory-blocks" aria-label="GPU memory 80 percent used">${Array.from({length:24}, (_, i) => `<i class="${i<19 ? 'used' : ''}"></i>`).join('')}</div><div class="hardware-end"><span>GPU utilization</span><b>84%</b></div></div>
    <div class="hardware-row"><span>${icon('overview')}<span>Processor<small>AMD Ryzen 9</small></span></span><strong>8<span>%</span></strong><svg viewBox="0 0 100 28" aria-hidden="true"><polyline points="0,22 8,19 16,21 24,14 32,19 40,9 48,17 56,20 64,15 72,21 80,18 88,21 100,19"/></svg></div>
    <div class="hardware-row"><span>${icon('services')}<span>System memory<small>22.4 of 64 GB</small></span></span><strong>35<span>%</span></strong><div class="mini-meter"><i style="width:35%"></i></div></div>
    <div class="hardware-row"><span>${icon('folder')}<span>Model storage<small>684 GB available</small></span></span><strong>31<span>%</span></strong><div class="mini-meter"><i style="width:31%"></i></div></div>
    <div class="hardware-foot">${icon('link')}<span>Tailscale connection</span><b>12 ms</b></div>
  </section>`;
}

function contextAllocation() {
  return `<div class="context-allocation"><div class="section-heading"><h3>Context allocation</h3><span>18,432 / 131,072 tokens</span></div><div class="context-track" aria-label="14 percent of context used"><span class="system" style="width:2.4%"></span><span class="prompt" style="width:8.4%"></span><span class="response" style="width:3.3%"></span></div><div class="context-legend"><span><i class="system"></i>System 3.1k</span><span><i class="prompt"></i>Prompt 11k</span><span><i class="response"></i>Response 4.3k</span><span class="available">112.6k available</span></div></div>`;
}

function modelRows(compact = false) {
  const filtered = models.filter(m => `${m.full} ${m.subtitle} ${m.quant}`.toLowerCase().includes(state.filter.toLowerCase()) && (state.modelFilter !== 'Favorites' || ['qwen', 'gemma', 'lfm'].includes(m.id)));
  if (!filtered.length) return '<div class="empty">No matching models. Try another name or quantization.</div>';
  return filtered.map(m => `<button class="model-row ${m.id===state.selected ? 'selected' : ''}" data-model="${m.id}" aria-pressed="${m.id===state.selected}">${badge(m)}<span class="model-row-name"><b>${m.full}</b><small>${compact ? m.quant : m.subtitle}</small></span><span class="quant-tag">${m.quant}</span><span class="file-size">${m.size}</span><span class="row-state">${m.id===state.active && state.running ? '<i></i>Loaded' : 'Ready'}</span>${icon('chevron')}</button>`).join('');
}

function recentRuns() {
  return `<section class="recent-runs"><div class="section-heading"><h2>Benchmark history</h2><button class="text-button" data-page="Benchmarks">View runs ${icon('arrow')}</button></div><button class="run-summary" data-action="inspect"><span class="run-icon">${icon('benchmarks')}</span><span><b>MMLU-Pro</b><small>Qwen3.8 27B</small></span><span class="run-score">83<small>/ 100</small></span>${icon('chevron')}</button><button class="run-summary" data-action="inspect"><span class="run-icon">${icon('check')}</span><span><b>IFEval</b><small>Qwen3.8 27B</small></span><span class="run-score">100<small>/ 100</small></span>${icon('chevron')}</button><p class="small-note">Illustrative scores from sample suites</p></section>`;
}

function modelDetail() {
  const m = selected();
  return `<aside class="model-detail"><div class="detail-top">${badge(m)}<span class="tag">GGUF</span><button class="icon-button" data-action="favorite" aria-label="Favorite ${m.full}">${icon('star')}</button></div><h2>${m.full}</h2><p>${m.subtitle}</p><div class="detail-tags"><span>${m.quant}</span><span>${m.params} parameters</span></div><dl><div><dt>Architecture</dt><dd>${m.architecture}</dd></div><div><dt>File size</dt><dd>${m.size}</dd></div><div><dt>Context window</dt><dd>${m.context}</dd></div><div><dt>File format</dt><dd>GGUF</dd></div></dl><div class="file-location"><span>${icon('folder')}Model file</span><code>/models/${m.file}</code></div><div class="preset-section"><div class="section-heading"><h3>Launch profile</h3><button class="text-button" data-action="configure">Edit</button></div><div class="preset"><span class="preset-icon">${icon('inference')}</span><span><b>Everyday inference</b><small>32k context, all GPU layers</small></span>${icon('check')}</div></div><div class="detail-buttons">${button('Configure launch', 'configure', 'play', 'primary')}${button('Compare models', 'shootout', 'benchmarks')}</div></aside>`;
}

function library() {
  return `<div class="library-view"><div class="page-heading"><div><h1>Model library<span class="count">36</span></h1><p>Your models, ready for the next session.</p></div><div class="action-row">${button('Scan folders', 'scan', 'restart')}${button('Download model', 'download', 'plus', 'primary')}</div></div><div class="library-split"><section class="model-list"><div class="library-toolbar"><label class="search-field">${icon('search')}<input type="search" id="model-search" placeholder="Find a model" value="${state.filter.replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;')}" aria-label="Find a model"/><kbd>/</kbd></label><div class="list-tabs"><button data-filter="All models" class="${state.modelFilter==='All models'?'active':''}">All models</button><button data-filter="Favorites" class="${state.modelFilter==='Favorites'?'active':''}">Favorites</button></div></div><div class="list-heading"><span>Model</span><span>Quantization</span><span>File size</span><span>Status</span></div><div id="model-rows">${modelRows()}</div><div class="library-note">${icon('folder')}<span>5 preview models from your 36-model library</span><button class="text-button" data-action="folders">Folders</button></div><div class="storage-usage"><span>Model storage</span><b>316 GB <small>of 1 TB</small></b><div class="mini-meter"><i style="width:31%"></i></div><span>684 GB available</span></div></section>${modelDetail()}</div></div>`;
}

function relayOverview() {
  const m = activeModel();
  return `<div class="page-heading"><div><h1>Workstation overview</h1><p>A clear view of what’s running.</p></div><button class="button" data-page="Models">${icon('plus')}Switch model</button></div><div class="relay-grid"><section class="session-panel"><div class="session-top"><span>Inference session</span>${status()}</div><div class="session-identity">${badge(m)}<div><h2>${m.full}</h2><p>${m.subtitle}<span class="separator">/</span>${m.quant}<span class="separator">/</span>llama.cpp</p></div></div><div class="session-readings"><div class="speed-reading"><span>Generation speed</span><strong>${state.running ? m.speed : '—'}<small>tok/s</small></strong></div><div><span>Model uptime</span><strong>${state.running ? '2h 18m' : '—'}</strong></div><div><span>Requests</span><strong>${state.running ? '1' : '0'}<small>active</small></strong></div></div><div class="chart-heading"><span>Generation history</span><div class="range-switch"><button data-range="1 min" class="${state.range==='1 min'?'active':''}">1 min</button><button data-range="5 min" class="${state.range==='5 min'?'active':''}">5 min</button></div></div>${graph()}<div class="chart-axis"><span>${state.range==='1 min'?'60 seconds':'5 minutes'} ago</span><span>Now</span></div>${contextAllocation()}${actionBar()}</section>${telemetry()}<section class="quick-library"><div class="section-heading"><h2>Ready to run</h2><button class="text-button" data-page="Models">Model library ${icon('arrow')}</button></div><div class="quick-models">${models.slice(0,3).map(m=>`<button data-select-and-open="${m.id}">${badge(m)}<b>${m.full}</b><small>${m.quant} <span>/</span> ${m.size}</small>${icon('arrow')}</button>`).join('')}</div></section>${recentRuns()}</div>`;
}

function sessionOverview() {
  const m = activeModel();
  return `<div class="session-layout"><section class="focus-session"><div class="focus-greeting"><span>Current session</span>${status()}</div><h1>${m.full}<span>${m.subtitle}</span></h1><div class="focus-meta"><span>${m.quant}</span><span>llama.cpp</span><span>CUDA</span><button class="text-button" data-page="Models">Change model ${icon('chevron')}</button></div><div class="focus-performance"><div><span>Generation</span><strong>${state.running?m.speed:'—'}<small>tokens / sec</small></strong></div><div class="focus-chart">${graph(true)}<div class="chart-axis"><span>Last 60 seconds</span><span>One active request</span></div></div></div>${actionBar()}<div class="focus-context"><div class="section-heading"><h2>Room to think</h2><span>14% context in use</span></div><div class="allocation-cells" aria-label="9 of 64 context blocks used">${Array.from({length:64},(_,i)=>`<i class="${i<2?'system':i<7?'prompt':i<9?'response':''}"></i>`).join('')}</div><div class="allocation-foot"><div><strong>18,432</strong><span>Tokens used</span></div><div><strong>112,640</strong><span>Available</span></div><span class="allocation-total">131,072 token window</span></div></div><div class="session-endpoint">${icon('link')}<code>orbit-host:1234</code><span>OpenAI-compatible endpoint</span><button class="text-button" data-action="copy-endpoint">Copy</button></div></section><aside class="activity-panel"><div class="section-heading"><h2>Session activity</h2><span>Today</span></div><ol class="timeline"><li><span class="event-icon">${icon('play')}</span><div><time>14:32</time><h3>Model loaded</h3><p>Qwen3.8 27B is ready.</p></div></li><li><span class="event-icon">${icon('check')}</span><div><time>14:18</time><h3>Shootout completed</h3><p>Two models compared. Original launch restored.</p><button class="text-button" data-page="Benchmarks">View comparison ${icon('arrow')}</button></div></li><li><span class="event-icon">${icon('download')}</span><div><time>13:56</time><h3>LFM added to library</h3><p>2.2 GB downloaded and verified.</p></div></li></ol><div class="next-run"><span class="next-icon">${icon('benchmarks')}</span><h3>Make the next comparison</h3><p>Same questions. Same settings. See which model works for you.</p>${button('Set up shootout','shootout','plus')}</div></aside><section class="resource-dock"><div>${icon('inference')}<span>GPU memory<b>19.2 <small>/ 24 GB</small></b></span><div class="mini-meter"><i style="width:80%"></i></div></div><div>${icon('overview')}<span>Processor<b>8<small>%</small></b></span><div class="mini-meter"><i style="width:8%"></i></div></div><div>${icon('services')}<span>Memory<b>22.4 <small>/ 64 GB</small></b></span><div class="mini-meter"><i style="width:35%"></i></div></div><div>${icon('folder')}<span>Disk available<b>684 <small>GB</small></b></span><div class="mini-meter"><i style="width:69%"></i></div></div></section></div>`;
}

function benchmarkView() {
  return `<div class="page-heading"><div><h1>Benchmarks</h1><p>Compare answers, not impressions.</p></div>${button('New shootout','shootout','plus','primary')}</div><div class="benchmark-layout"><section class="comparison-panel"><div class="section-heading"><h2>Your last shootout</h2><span>Original launch restored</span></div><p class="muted">MMLU-Pro sample suite</p><div class="versus">${models.slice(0,2).map((m,i)=>`<div>${badge(m)}<h3>${m.full}</h3><span>${m.quant}</span><strong>${i===0?'83':'67'}<small>/ 100</small></strong><p>${i===0?'5':'4'} of 6 correct</p></div>`).join('')}</div><div class="compare-footer"><span>${icon('check')}Identical prompts and launch profile</span>${button('Compare answers','inspect','arrow')}</div><p class="small-note">Illustrative scores, timings, and answers</p></section><aside class="suite-panel"><h2>Available suites</h2><div><span class="suite-icon">${icon('benchmarks')}</span><h3>MMLU-Pro</h3><p>Cross-domain reasoning</p><small>6 questions in this sample</small><button class="text-button" data-action="shootout">Choose suite ${icon('arrow')}</button></div><div><span class="suite-icon">${icon('check')}</span><h3>IFEval</h3><p>Instruction following</p><small>5 questions in this sample</small><button class="text-button" data-action="shootout">Choose suite ${icon('arrow')}</button></div></aside><section class="runs-table"><div class="section-heading"><h2>Saved runs</h2><span>3 sample runs</span></div><table><thead><tr><th>Model / suite</th><th>Score</th><th>Answers</th><th>Generation</th><th></th></tr></thead><tbody>${[models[0],models[1],models[2]].map((m,i)=>`<tr><td><b>${m.full}</b><small>${i===2?'IFEval':'MMLU-Pro'}</small></td><td>${[83,67,100][i]}<span class="muted">/100</span></td><td>${i===2?'5 / 5':'6 / 6'}</td><td>${m.speed} tok/s</td><td><button class="text-button" data-action="inspect">Inspect ${icon('chevron')}</button></td></tr>`).join('')}</tbody></table></section></div>`;
}

function inferenceView() {
  return `<div class="page-heading"><div><h1>Inference</h1><p>The model and the settings behind your session.</p></div>${status()}</div><div class="inference-preview"><section class="launch-preview">${badge(activeModel())}<h2>${activeModel().full}</h2><p class="muted">${activeModel().quant} / llama.cpp</p><div class="launch-summary"><span>Context<b>131,072 tokens</b></span><span>GPU layers<b>All layers</b></span><span>Flash attention<b>Enabled</b></span><span>Bind address<b>0.0.0.0:1234</b></span></div>${actionBar()}</section>${telemetry()}</div>`;
}

function otherView() {
  if (state.page==='Services') return `<div class="page-heading"><div><h1>Services</h1><p>One workstation. Everything accounted for.</p></div>${button('Add service','add-service','plus','primary')}</div><section class="services-preview">${['llama.cpp','Orbit backend','Orbit interface'].map((name,i)=>`<div>${icon(i?'services':'inference')}<span><b>${name}</b><small>${['Inference engine','Host management','Web interface'][i]}</small></span><span class="status"><i></i>${i===0&&!state.running?'Stopped':'Healthy'}</span>${button(i===0?'Configure':'Details',i===0?'configure':'service-details',i===0?'inference':'chevron')}</div>`).join('')}</section>`;
  return `<div class="page-heading"><div><h1>Workspace settings</h1><p>A few choices that make Orbit yours.</p></div></div><section class="settings-preview"><h2>Appearance</h2><p class="muted">All three studies have light and dark variations.</p><div>${button('Light mode','light','sun',state.mode==='light'?'primary':'')}${button('Dark mode','dark','moon',state.mode==='dark'?'primary':'')}</div><h2>Preview host</h2>${host()}<p class="small-note">This standalone design study has no connection to your Ubuntu host.</p></section>`;
}

function render() {
  document.body.dataset.concept = state.concept;
  document.body.dataset.mode = state.mode;
  document.querySelectorAll('.concept-picker button').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.concept===state.concept)));
  const appearance = document.querySelector('#appearance');
  appearance.innerHTML = icon(state.mode==='dark'?'sun':'moon');
  appearance.setAttribute('aria-label', `Switch to ${state.mode==='dark'?'light':'dark'} mode`);
  const content = state.page==='Models' ? library() : state.page==='Benchmarks' ? benchmarkView() : state.page==='Inference' ? inferenceView() : state.page==='Overview' ? (state.concept==='session'?sessionOverview():relayOverview()) : otherView();
  if(state.concept==='workbench') {
    app.innerHTML = `<div class="workbench-shell"><header class="workbench-header">${brand()}${host()}<div class="workbench-header-right"><span class="sample-label">Design preview</span><button class="icon-button" data-action="configure" aria-label="Quick configuration">${icon('settings')}</button></div></header><nav class="top-nav" aria-label="Workspace">${navItems.map(n=>pageLink(n)).join('')}</nav><main class="workbench-main">${content}</main><div class="running-dock">${badge(activeModel())}<span><b>${activeModel().full}</b><small>${state.running?'Loaded in llama.cpp':'Session stopped'}</small></span>${status()}<div class="dock-speed"><b>${state.running?activeModel().speed:'—'}</b><small>tok/s</small></div><div class="dock-context"><span>Context <b>14%</b></span><div class="mini-meter"><i style="width:14%"></i></div></div><button class="icon-button" data-action="toggle-server" aria-label="${state.running?'Stop':'Start'} preview server">${icon(state.running?'pause':'play')}</button><button class="text-button" data-page="Inference">Session details ${icon('chevron')}</button></div></div>${footer()}`;
  } else if(state.concept==='session') {
    app.innerHTML=`<div class="session-shell"><aside class="icon-rail">${brand()}<nav aria-label="Workspace">${navItems.map(n=>pageLink(n,true)).join('')}</nav><span class="rail-avatar">T</span></aside><div class="session-workspace"><header class="session-header"><span>${state.page==='Overview'?'Session':state.page}</span>${host()}<span class="sample-label">Design preview</span></header><main>${content}</main></div></div>${footer()}`;
  } else {
    app.innerHTML=`<div class="relay-shell"><aside class="sidebar">${brand()}${host()}<nav aria-label="Workspace">${navItems.map(n=>pageLink(n)).join('')}</nav><div class="rail-bottom"><span class="rail-avatar">T</span><span><b>Personal workspace</b><small>Design preview</small></span></div></aside><div class="relay-workspace"><header class="app-header"><span>Workspace <span class="slash">/</span> <b>${state.page}</b></span><div><button class="text-button" data-action="search">${icon('search')}Quick find<kbd>/</kbd></button><span class="header-host">${icon('link')}Tailscale</span></div></header><main>${content}</main></div></div>${footer()}`;
  }
}

let toastTimer;
function toast(message) {
  clearTimeout(toastTimer);
  const el=document.querySelector('#toast');
  el.innerHTML=`${icon('check')}<span>${message}</span>`;
  el.classList.add('visible');
  toastTimer=setTimeout(()=>el.classList.remove('visible'),3500);
}
function openDialog(content) {
  dialog.innerHTML=`<div class="dialog-head"><span>Orbit design preview</span><button class="icon-button" data-action="close-dialog" aria-label="Close preview">${icon('close')}</button></div>${content}`;
  dialog.showModal();
}
function configure() {
  const m=selected();
  openDialog(`<form id="launch-form"><div class="dialog-title">${badge(m)}<div><h2 id="config-title">Configure ${m.full}</h2><p>${m.quant} / ${m.size}</p></div></div><label>Model<select name="model">${models.map(m=>`<option value="${m.id}"${state.selected===m.id?' selected':''}>${m.full} — ${m.quant}</option>`).join('')}</select></label><div class="form-grid"><label>Context size<select name="context"><option>32,768 tokens</option><option>65,536 tokens</option><option>131,072 tokens</option></select></label><label>GPU layers<select><option>All layers</option><option>32 layers</option><option>CPU only</option></select></label><label>Threads<input type="number" value="16" min="1" max="64"/></label><label>Bind address<select><option>0.0.0.0</option><option>Tailscale address</option></select></label></div><label class="check-row"><input type="checkbox" checked/>Flash attention<span>Reduce memory bandwidth</span></label><label class="check-row"><input type="checkbox" checked/>Continuous batching<span>Serve concurrent requests</span></label><div class="preview-command"><span>Command preview</span><code>llama-server --model ${m.file}<br>--ctx-size 32768 --n-gpu-layers all<br>--host 0.0.0.0 --flash-attn on</code></div><p class="small-note">This launches a visual preview session only.</p><div class="dialog-actions"><button class="button" type="button" data-action="close-dialog">Cancel</button><button class="button primary" type="submit">${icon('play')}Preview launch</button></div></form>`);
}

document.addEventListener('click',event=>{
  const target=event.target.closest('button');
  if(!target) return;
  if(target.dataset.concept) {
    state.concept=target.dataset.concept; state.page=concepts[state.concept].page; state.mode=concepts[state.concept].mode; state.filter='';
    const url=new URL(location.href); url.searchParams.set('concept',state.concept); history.replaceState(null,'',url); render(); return;
  }
  if(target.id==='appearance') {state.mode=state.mode==='dark'?'light':'dark';render();return;}
  if(target.dataset.page) {state.page=target.dataset.page; state.filter=''; render();return;}
  if(target.dataset.model) {state.selected=target.dataset.model;render();return;}
  if(target.dataset.selectAndOpen) {state.selected=target.dataset.selectAndOpen;state.page='Models';render();return;}
  if(target.dataset.range) {state.range=target.dataset.range;render();return;}
  if(target.dataset.filter) {state.modelFilter=target.dataset.filter;render();return;}
  const action=target.dataset.action;
  if(action==='configure') configure();
  if(action==='close-dialog') dialog.close();
  if(action==='toggle-server') {state.running=!state.running;render();toast(`Preview session ${state.running?'started':'stopped'}.`);}
  if(action==='restart') {state.running=true;render();toast('Preview session restarted.');}
  if(action==='favorite') toast(`${selected().full} added to preview favorites.`);
  if(action==='scan') toast('Preview scan complete. Five sample models available.');
  if(action==='light'||action==='dark') {state.mode=action;render();}
  if(action==='search') {state.page='Models';render();document.querySelector('#model-search').focus();}
  if(action==='copy-endpoint') {navigator.clipboard?.writeText('http://orbit-host:1234').then(()=>toast('Example endpoint copied.')).catch(()=>toast('Example endpoint: orbit-host:1234'));}
  if(action==='folders') openDialog(`<h2 id="config-title">Model folders</h2><div class="folder-preview">${icon('folder')}<code>/mnt/Models and data</code></div><div class="folder-preview">${icon('folder')}<code>/home/your-user/models</code></div><p class="small-note">Example folders for this design study.</p>`);
  if(action==='download') openDialog(`<form id="download-form"><h2 id="config-title">Download a model</h2><p class="muted">Add a GGUF file to your library.</p><label>Hugging Face file URL<input type="url" placeholder="https://huggingface.co/…/model.gguf" required/></label><label>Destination<select><option>/models</option></select></label><p class="small-note">The preview adds a sample queue item without downloading a file.</p><div class="dialog-actions"><button class="button primary">${icon('download')}Preview download</button></div></form>`);
  if(action==='shootout') openDialog(`<form id="shootout-form"><h2 id="config-title">Set up a shootout</h2><p class="muted">Compare two models on the same questions.</p><label>Benchmark suite<select><option>MMLU-Pro sample</option><option>IFEval sample</option></select></label><div class="form-grid"><label>Reference model<select name="a">${models.map(m=>`<option value="${m.id}">${m.full}</option>`).join('')}</select></label><label>Candidate model<select name="b">${models.map(m=>`<option value="${m.id}"${m.id==='gemma'?' selected':''}>${m.full}</option>`).join('')}</select></label></div><div class="restoration-note">${icon('restart')}Original launch restored after comparison</div><p class="small-note">This adds a visual queue item only.</p><div class="dialog-actions"><button class="button" type="button" data-action="close-dialog">Cancel</button><button class="button primary">${icon('benchmarks')}Preview shootout</button></div></form>`);
  if(action==='inspect') openDialog(`<h2 id="config-title">Compare answers</h2><p class="muted">MMLU-Pro sample / illustrative result</p><div class="answer-question">Which process converts an RNA sequence into a protein?</div><div class="answer-comparison"><div><h3>Qwen3.8 27B</h3><span class="answer-correct">Correct</span><p>Translation converts the sequence encoded in messenger RNA into a chain of amino acids.</p><small>61.8 tok/s</small></div><div><h3>Gemma 4 26B</h3><span class="answer-correct">Correct</span><p>Translation. Ribosomes read mRNA codons and assemble the corresponding protein.</p><small>42.6 tok/s</small></div></div><div class="dialog-actions">${button('Done','close-dialog',null,'primary')}</div>`);
  if(action==='add-service'||action==='service-details') openDialog(`<h2 id="config-title">Service details</h2><div class="service-preview-info"><span>Service manager<b>systemd</b></span><span>Start on boot<b>Enabled</b></span><span>State<b>Healthy</b></span></div><p class="small-note">Illustrative service information for this preview.</p>`);
});
document.addEventListener('input',event=>{
  if(event.target.id==='model-search') {state.filter=event.target.value;document.querySelector('#model-rows').innerHTML=modelRows();}
});
document.addEventListener('change',event=>{
  if(event.target.name==='model'&&event.target.closest('#launch-form')) {
    const m=models.find(m=>m.id===event.target.value);
    dialog.querySelector('.dialog-title h2').textContent=`Configure ${m.full}`;
    dialog.querySelector('.dialog-title p').textContent=`${m.quant} / ${m.size}`;
    dialog.querySelector('.preview-command code').textContent=`llama-server --model ${m.file}\n--ctx-size 32768 --n-gpu-layers all\n--host 0.0.0.0 --flash-attn on`;
  }
});
document.addEventListener('submit',event=>{
  event.preventDefault();
  if(event.target.id==='launch-form') {state.active=new FormData(event.target).get('model');state.selected=state.active;state.running=true;dialog.close();render();toast(`${activeModel().full} loaded in the preview.`);}
  if(event.target.id==='download-form') {dialog.close();toast('Sample download added to the preview queue.');}
  if(event.target.id==='shootout-form') {
    const data=new FormData(event.target);
    if(data.get('a')===data.get('b')) {toast('Choose two different models.');return;}
    dialog.close();state.page='Benchmarks';render();toast('Sample shootout added to the preview queue.');
  }
});
document.addEventListener('keydown',event=>{
  if(event.key==='/'&&!['INPUT','TEXTAREA','SELECT'].includes(event.target.tagName)&&!dialog.open) {event.preventDefault();state.page='Models';render();document.querySelector('#model-search').focus();}
});
render();
