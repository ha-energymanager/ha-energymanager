function emTariffCompatiblePlan(plan) {
    if (plan.limitations != null && (!Array.isArray(plan.limitations) || plan.limitations.length)) return false;
    if (plan.plan_types != null && (!Array.isArray(plan.plan_types) || plan.plan_types.some(type => !["single rate", "time of use", "ev plan"].includes(String(type).trim().toLowerCase())))) return false;
    if (plan.source === "uta" && (!Array.isArray(plan.plan_types) || !plan.plan_types.length)) return false;
    return true;
}

function emTariffEligiblePlan(plan, distributor, postcode, postcodeNetworks) {
    if (!emTariffCompatiblePlan(plan) || !distributor || ["unknown", "unavailable", "not configured"].includes(distributor.toLowerCase())) return false;
    if (String(plan.dnsp || "").trim().toLowerCase() !== distributor.toLowerCase()) return false;
    if (/^\d{4}$/.test(postcode)) {
        if (postcodeNetworks && !Object.keys(postcodeNetworks).some(network => network.toLowerCase() === distributor.toLowerCase())) return false;
        if (plan.excluded_postcodes != null && !Array.isArray(plan.excluded_postcodes)) return false;
        if (plan.excluded_postcodes?.some(value => String(value).trim() === postcode)) return false;
    }
    return true;
}

function emTariffMaxExportRate(doc) {
  if (doc?.format !== "energy_manager_custom_tariff" || doc.version !== 2 || !doc.entities) return null;
  let highest = 0;
  for (let n = 1; n <= 3; n++) {
    const enabled = doc.entities["input_boolean.other_export_" + n];
    if (typeof enabled !== "boolean") return null;
    if (!enabled) continue;
    const rate = doc.entities["input_number.other_export_" + n + "_tariff"];
    if (typeof rate !== "number" || !Number.isFinite(rate)) return null;
    highest = Math.max(highest, rate);
  }
  return highest;
}

class EnergyManagerTariffSimulator extends HTMLElement {
  setConfig(config) {
    this.config = config;
    clearTimeout(this.accountTimer);
    clearTimeout(this.coverageRefreshTimer);
    clearTimeout(this.usageTimer);
    this.coveragePending = false;
    this.coverageDueAt = 0;
    this.accountRequest = null;
    this.account = null;
    this.coverage = null;
    this.usageBlocked = false;
    this.distributor = undefined;
    this.postcode = undefined;
    clearTimeout(this.postcodeSaveTimer);
    this.postcodeSave = null;
    this.postcodeSaveError = "";
    this.exportRateCache = new Map();
    this.exportRateBatch = null;
    this.lastPayload = null;
    this.resultGrid = null;
    this.planPanel = null;
    if (!this.shadowRoot) this.attachShadow({ mode: "open" });
    this.shadowRoot.innerHTML = `
      <style>
        :host { display:block; color:var(--primary-text-color,#172e2a); }
        ha-card {
          display:block; container-type:inline-size;
          --sim-paper:var(--card-background-color,#fff);
          --sim-muted:var(--secondary-text-color,#4e6864);
          --sim-rule:color-mix(in srgb,var(--sim-accent) 15%,var(--divider-color,#dce6e1));
          --sim-accent:#16846f;
          --sim-tint:color-mix(in srgb,var(--sim-accent) 11%,var(--sim-paper));
          --sim-track:color-mix(in srgb,var(--sim-accent) 8%,var(--sim-paper));
          --sim-credit:color-mix(in srgb,#087965 62%,var(--primary-text-color,#172e2a));
          --sim-cost:color-mix(in srgb,#a45d30 70%,var(--primary-text-color,#172e2a));
          background:color-mix(in srgb,var(--sim-accent) 5%,var(--primary-background-color,#f6f8f7));
          border:0; box-shadow:none;
        }
        * { box-sizing:border-box; }
        [hidden] { display:none !important; }
        #quality-warning,.quality-warning { color:var(--sim-muted); font-size:.84rem; line-height:1.45; font-weight:400; padding:5px 0; }
        #quality-warning[data-blocking="true"] { color:var(--warning-color,#e6a23c); border:1px solid currentColor; border-radius:8px; padding:10px; }
        h2,h3,h4,p,dl { margin:0; }
        #sim-access { padding:14px 18px; display:flex; flex-wrap:wrap; align-items:center; gap:10px 18px; width:100%; }
        #sim-premium-preview { flex:1; min-width:min(100%,260px); display:grid; gap:5px; }
        #sim-access p { color:var(--sim-muted); line-height:1.45; font-size:.9rem; }
        #sim-access .premium-label { display:inline-flex; align-items:center; gap:6px; color:var(--sim-credit); font-size:.94rem; font-weight:700; }
        #sim-access .premium-label ha-icon { --mdc-icon-size:18px; }
        #sim-access-note { flex-basis:100%; font-size:.9rem; }
        #sim-access-retry { flex:none; min-height:36px; font-size:.85rem; }
        .layout { width:min(1320px,calc(100% - 48px)); margin-inline:auto; padding:36px 0 28px; display:grid; gap:20px; }
        .hero h2 { font-size:clamp(1.8rem,3.2cqi,2.65rem); letter-spacing:-.044em; line-height:1.08; }
        .hero p { margin-top:7px; color:var(--sim-muted); }
        .surface { min-width:0; background:var(--sim-paper); border:1px solid var(--sim-rule); border-radius:18px;
          box-shadow:0 6px 22px rgb(15 42 31 / 6%); }
        form { padding:18px 22px 14px; display:grid; gap:12px; }
        form label, .field { min-width:0; display:grid; gap:5px; font-size:.87rem; font-weight:600; }
        .main-fields { display:grid; grid-template-columns:minmax(0,1.35fr) minmax(0,.95fr) repeat(2,minmax(0,1fr)) auto;
          align-items:end; gap:12px; }
        .fields, #season-settings, #month-settings { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(155px,100%),1fr)); gap:12px; }
        input,select,button,.picker-toggle { font:inherit; color:inherit; }
        input:not([type=checkbox]),select,button,.picker-toggle {
          background:var(--sim-paper); padding:9px 11px; min-height:42px;
          border:1px solid var(--sim-rule); border-radius:9px;
        }
        input:not([type=checkbox]),select { width:100%; }
        input[type=checkbox] { accent-color:var(--sim-accent); }
        button,summary { cursor:pointer; }
        button:disabled { opacity:.55; cursor:not-allowed; }
        button:focus-visible, summary:focus-visible, input:focus-visible, select:focus-visible { outline:2px solid var(--sim-accent); outline-offset:2px; }
        .run { background:#12695b; color:white; border-color:transparent; font-weight:700; white-space:nowrap; }
        .picker { position:relative; width:100%; }
        .picker-toggle { list-style:none; display:flex; justify-content:space-between; gap:6px; align-items:center; min-width:0; }
        .picker-toggle::-webkit-details-marker, .settings-toggle::-webkit-details-marker { display:none; }
        .picker-toggle::after { content:"▾"; color:var(--sim-muted); }
        .picker[open] .picker-toggle::after { transform:rotate(180deg); }
        .picker-content { position:absolute; z-index:2; inset-inline-start:0; top:calc(100% + 6px); width:min(420px,75cqi);
          padding:12px; display:grid; gap:8px; }
        #alternatives { max-height:240px; overflow:auto; }
        #alternatives label { display:flex; align-items:flex-start; gap:7px; padding:6px 3px; font-weight:450; }
        #alternatives label:has(:checked) { background:var(--sim-tint); border-radius:5px; }
        #alternatives label:has(:disabled) { opacity:.65; }
        .settings { border-top:1px solid var(--sim-rule); }
        .settings-toggle { list-style:none; padding:11px 0 0; display:flex; flex-wrap:wrap; justify-content:space-between;
          color:var(--sim-credit); gap:6px 12px; font-size:.88rem; font-weight:650; }
        .settings-toggle > span:first-child::before { content:"›"; font-weight:800; display:inline-block; margin-inline-end:8px; }
        .settings[open] .settings-toggle > span:first-child::before { transform:rotate(90deg); }
        #settings-overview { color:var(--sim-muted); font-weight:450; }
        .settings-body { display:grid; gap:12px; padding-top:10px; }
        .settings-body > label { max-width:320px; }
        .setup-note,#ev-note,#period-note,#coverage-note,#selection-hint,#status { color:var(--sim-muted); font-size:.86rem; }
        .setup-note { display:grid; gap:5px; }
        #postcode-setup { display:grid; gap:6px; padding:12px; border:1px solid var(--sim-rule); border-radius:9px; background:var(--sim-tint); }
        .postcode-controls { display:flex; gap:8px; align-items:end; flex-wrap:wrap; }
        .postcode-controls label { max-width:180px; }
        #postcode-status { color:var(--sim-muted); font-size:.86rem; }
        #postcode-retry { justify-self:start; }
        .setup-note > :empty,#status:empty,#replay-period:empty,#unavailable:empty,#results:empty { display:none; }
        #data-details { font-size:.83rem; color:var(--sim-muted); }
        #data-details summary { padding-block:2px; }
        #data-details > div { display:grid; gap:4px; margin-top:4px; }
        #period-note { margin:0; padding-inline-start:1.35em; }
        #period-note:empty { display:none; }
        #period-note li + li { margin-top:4px; }
        #retry-coverage { justify-self:start; }
        #job-callout { position:sticky; top:0; z-index:3; padding:12px 15px; display:flex; align-items:center; gap:10px;
          flex-wrap:wrap; background:var(--sim-tint); border:1px solid var(--sim-accent); border-inline-start-width:4px; border-radius:9px; font-weight:650; }
        #job-callout:not(:has(#job-status:not(:empty), #cancel-comparison:not([hidden]))) { display:none; }
        #job-status { flex:1 1 200px; }
        #replay-period { color:var(--sim-muted); font-size:.87rem; }
        #unavailable { padding:12px 16px; border:1px solid var(--sim-rule); border-inline-start:3px solid var(--warning-color,#ae6b2f); border-radius:9px; }
        #unavailable p { margin:8px 0 0; }
        #unavailable ul { margin:4px 0 0; padding-inline-start:20px; }
        .results-area { display:grid; gap:10px; }
        .results-area:not(:has(#status:not(:empty),#unavailable:not(:empty),#results:not(:empty))) { display:none; }
        .results-head { display:flex; justify-content:space-between; align-items:baseline; gap:6px 16px; flex-wrap:wrap; }
        .results-head h3 { font-size:1.65rem; letter-spacing:-.03em; }
        .results-grid { display:grid; grid-template-columns:minmax(0,1.62fr) minmax(0,1fr); gap:20px; align-items:start; margin-top:12px; }
        .chart { padding:20px; }
        .chart h4,.plan-summary h4 { font-size:1.1rem; letter-spacing:-.015em; }
        .chart p { margin:3px 0 15px; color:var(--sim-muted); font-size:.85rem; }
        .chart-axis { display:grid; grid-template-columns:1fr auto 1fr; margin:0 13px 6px; color:var(--sim-muted); font-size:.8rem; }
        .chart-axis span:last-child { text-align:right; }
        .result { display:grid; width:100%; padding:10px 12px; gap:8px; text-align:start; border-color:transparent; border-radius:10px; }
        .result:hover,.result[aria-pressed="true"] { background:var(--sim-tint); }
        .result[aria-pressed="true"] { border-color:color-mix(in srgb,var(--sim-accent) 42%,var(--sim-paper)); }
        .result.current-plan {
          border-color:#5b98d8; background:color-mix(in srgb,#5b98d8 8%,var(--sim-paper));
        }
        .result.current-plan:hover,.result.current-plan[aria-pressed="true"] {
          background:color-mix(in srgb,#5b98d8 17%,var(--sim-paper));
        }
        .result.current-plan[aria-pressed="true"] { box-shadow:inset 0 0 0 1px #5b98d8; }
        .caption { display:flex; justify-content:space-between; gap:4px 12px; flex-wrap:wrap; align-items:baseline; }
        .caption strong { font-weight:670; overflow-wrap:anywhere; }
        .plan-chip { display:inline-block; margin-inline-start:6px; border-radius:20px; padding:2px 7px;
          font-size:.71rem; font-weight:700; vertical-align:middle; }
        .current-chip { padding:3px 9px; font-size:.76rem; background:#cfe8ff; color:#123f69; }
        .savings-chip { background:var(--sim-savings-bg,#d6f8e6); color:#12563d; }
        .amount { white-space:nowrap; margin-inline-start:auto; font-weight:680; font-variant-numeric:tabular-nums; }
        .credit .amount, .credit .plan-net { color:var(--sim-credit); }
        .cost .amount, .cost .plan-net { color:var(--sim-cost); }
        .track { position:relative; display:block; height:13px; background:var(--sim-track); border-radius:4px; }
        .track::after { content:""; position:absolute; left:50%; top:-2px; bottom:-2px; border-left:1px solid var(--sim-muted); }
        .bar { position:absolute; top:1px; bottom:1px; border-radius:3px; background:var(--sim-muted); }
        .credit .bar { background:var(--sim-accent); }
        .cost .bar { background:#ad6432; }
        .plan-summary { overflow:hidden; }
        .plan-top { padding:20px 23px; border-bottom:1px solid var(--sim-rule); background:linear-gradient(125deg,var(--sim-tint),var(--sim-paper)); }
        .plan-top h4 { color:var(--sim-credit); margin-bottom:13px; }
        .plan-name { font-size:1.65rem; font-weight:720; letter-spacing:-.035em; line-height:1.16; overflow-wrap:anywhere; }
        .plan-region,.plan-note { color:var(--sim-muted); font-size:.86rem; margin-top:5px; }
        .plan-links { display:flex; flex-wrap:wrap; gap:6px 14px; margin-top:12px; font-size:.86rem; }
        .plan-links a { color:var(--sim-credit); font-weight:650; text-decoration:underline; text-underline-offset:2px; }
        .plan-net { margin-top:14px; font-size:clamp(2rem,4cqi,3.2rem); font-weight:730; line-height:1.08; letter-spacing:-.065em; overflow-wrap:anywhere; }
        .plan-bottom { padding:16px 23px 19px; }
        .plan-compare { font-size:1.05rem; font-weight:700; }
        .savings-callout { display:grid; gap:4px; padding:13px 16px; margin-bottom:12px;
          border-radius:10px; border-inline-start:4px solid #2a9769;
          color:#124331; background:var(--sim-savings-bg,#d6f8e6); }
        .savings-callout strong { font-size:1.8rem; letter-spacing:-.045em; line-height:1.08; }
        .savings-label { font-size:.86rem; font-weight:700; }
        .savings-context { font-size:.83rem; }
        .plan-totals { margin-top:10px; border-top:1px solid var(--sim-rule); padding-top:8px; display:grid; gap:4px; font-size:.86rem; }
        .plan-totals > div { display:flex; justify-content:space-between; gap:8px; }
        .plan-totals dd { margin:0; text-align:end; font-weight:650; }
        .plan-bottom details { margin-top:10px; color:var(--sim-muted); font-size:.85rem; }
        .plan-bottom summary { color:var(--sim-credit); font-weight:650; }
        .estimate { color:var(--sim-muted); line-height:1.48; font-size:.86rem; padding:2px 0; }
        .estimate strong { color:inherit; }
        :host([data-em-dark]) ha-card {
          --sim-paper:#20262e;
          --sim-muted:#bcc6d1;
          --sim-rule:#3c4755;
          --sim-accent:#5ee0b5;
          --sim-tint:#263c37;
          --sim-track:#303944;
          --sim-credit:#5ee0b5;
          --sim-cost:#ffaa78;
          --sim-savings-bg:#263c37;
          color:#f5f7fa; color-scheme:dark;
          background:#14181d;
        }
        :host([data-em-dark]) .surface { box-shadow:none; }
        :host([data-em-dark]) input:not([type=checkbox]),
        :host([data-em-dark]) select,
        :host([data-em-dark]) button:not(.result),
        :host([data-em-dark]) .picker-toggle { background:#14181d; border-color:#65758a; }
        :host([data-em-dark]) input::placeholder { color:var(--sim-muted); }
        :host([data-em-dark]) button.run { background:#247a69; border-color:transparent; color:#fff; }
        :host([data-em-dark]) button.run:disabled { background:#31534f; color:#bcc6d1; opacity:1; }
        :host([data-em-dark]) .result[aria-pressed="true"] { border-color:var(--sim-accent); }
        :host([data-em-dark]) .result.current-plan { border-color:#79b9ff; background:#27323f; }
        :host([data-em-dark]) .result.current-plan:hover,
        :host([data-em-dark]) .result.current-plan[aria-pressed="true"] { background:#23384b; }
        :host([data-em-dark]) .result.current-plan[aria-pressed="true"] { box-shadow:inset 0 0 0 1px #79b9ff; }
        :host([data-em-dark]) .cost .bar { background:var(--sim-cost); }
        :host([data-em-dark]) .plan-top { background:#1c302d; }
        :host([data-em-dark]) .savings-chip,
        :host([data-em-dark]) .savings-callout { color:var(--sim-credit); }
        :host([data-em-dark]) .savings-callout { border-inline-start-color:var(--sim-credit); }
        :host([data-em-dark]) #quality-warning[data-blocking="true"] { color:#ffca80; }
        :host([data-em-dark]) #unavailable { border-inline-start-color:#ffca80; }
        @container (max-width:940px) {
          .main-fields { grid-template-columns:repeat(2,minmax(0,1fr)); }
          .run { justify-self:start; }
        }
        @container (max-width:760px) {
          .layout { width:calc(100% - 26px); padding-top:22px; gap:14px; }
          .results-grid { grid-template-columns:minmax(0,1fr); gap:12px; }
          .chart,form { padding:14px; }
          .chart .plan-summary { margin:6px 0 8px; }
          .plan-net { font-size:2.3rem; }
        }
        @container (max-width:500px) {
          .main-fields { grid-template-columns:minmax(0,1fr); }
          .picker-content { position:static; width:100%; margin-top:4px; box-shadow:none; }
        }
      </style>
      <ha-card>
        <div class="layout">
          <div class="hero">
            <h2>Tariff Simulator</h2>
            <p>Compare plans using your household energy history.</p>
          </div>
          <section id="sim-access" class="surface" aria-label="Simulator access">
            <div id="sim-access-note" role="status" aria-live="polite">Verifying your Energy Manager subscription…</div>
            <div id="sim-premium-preview" hidden>
              <div class="premium-label"><ha-icon icon="mdi:lock" aria-hidden="true"></ha-icon> Preview mode · Premium required to run comparisons</div>
              <p>Explore the available tariffs, select up to four alternatives and configure your scenarios below. Subscribe to Premium to compare estimated electricity bills, export credits and potential savings using your own energy history.</p>
            </div>
            <button id="sim-access-retry" type="button" hidden>Refresh subscription status</button>
          </section>
          <div id="job-callout" hidden>
            <div id="job-status" role="status" aria-live="polite"></div>
            <button id="cancel-comparison" type="button" hidden>Cancel comparison</button>
          </div>
          <form class="surface" hidden inert>
            <div id="postcode-setup" hidden>
              <div class="postcode-controls">
                <label>Postcode
                  <input id="postcode-input" type="text" inputmode="numeric" autocomplete="postal-code"
                    placeholder="e.g. 4016" aria-describedby="postcode-status" disabled>
                </label>
                <button id="postcode-retry" type="button" hidden>Retry</button>
              </div>
              <small id="postcode-status" role="status" aria-live="polite"></small>
            </div>
            <div class="main-fields">
              <label>Current tariff<select name="current" required></select></label>
              <div class="field">
                <span id="alternative-label">Alternative tariffs</span>
                <details id="tariff-picker" class="picker">
                  <summary class="picker-toggle" aria-labelledby="alternative-label tariff-selection">
                    <span id="tariff-selection">Account tier pending</span>
                  </summary>
                  <div class="picker-content surface">
                    <input id="tariff-search" aria-label="Search alternative tariffs" type="search" placeholder="Search by provider or plan">
                    <div class="fields">
                      <label>Retailer<select id="tariff-retailer"><option value="">All retailers</option></select></label>
                      <label>Plan type<select id="tariff-type">
                        <option value="">All plan types</option>
                        <option value="single rate">Single rate</option>
                        <option value="time of use">Time of use</option>
                        <option value="ev plan">EV plan</option>
                      </select></label>
                      <label>Best export rate<select id="tariff-export-rate" aria-describedby="tariff-export-note">
                        <option value="">Any export rate</option>
                        <option value="0.10">10¢/kWh or more</option>
                        <option value="0.15">15¢/kWh or more</option>
                        <option value="0.20">20¢/kWh or more</option>
                        <option value="0.25">25¢/kWh or more</option>
                        <option value="0.30">30¢/kWh or more</option>
                        <option value="0.40">40¢/kWh or more</option>
                      </select></label>
                    </div>
                    <small id="tariff-export-note" role="status" hidden></small>
                    <small id="tariff-location"></small>
                    <div id="alternatives"></div>
                    <div id="tariff-no-matches" hidden>No matching tariffs.</div>
                  </div>
                </details>
              </div>
              <label>Comparison period
                <select name="period" required>
                  <option value="previous_day">Previous day</option>
                  <option value="last_7_days">Last 7 complete days</option>
                  <option value="last_24_hours" data-premium>Last 24 hours</option>
                  <option value="last_30_days" data-premium>Last 30 days</option>
                  <option value="last_full_month" data-premium>Last full month</option>
                  <option value="last_6_months" data-premium>Last 6 months</option>
                  <option value="last_year" data-premium>Last year</option>
                  <option value="season" data-premium>Completed season</option>
                  <option value="month" data-premium>Selected month</option>
                  <option value="custom" data-premium>Custom date range</option>
                </select>
              </label>
              <label>EV charging
                <select name="ev_mode" aria-describedby="ev-note">
                  <option value="recorded">As recorded</option>
                  <option value="night">Night · 12 am–6 am · grid</option>
                  <option value="day">Day · 9 am–4 pm · solar and grid</option>
                  <option value="none">No EV charging</option>
                </select>
              </label>
              <button class="run" type="submit" disabled>Run comparison</button>
            </div>
            <div id="season-settings" hidden>
              <label>Season<select name="season" disabled>
                <option value="summer">Summer</option><option value="autumn">Autumn</option><option value="winter">Winter</option><option value="spring">Spring</option>
              </select></label>
              <label>Starting year<select name="season_year" disabled></select></label>
            </div>
            <div id="month-settings" hidden>
              <label>Month type<select name="month_basis" disabled>
                <option value="calendar">Calendar month</option>
                <option value="billing">Billing period</option>
              </select></label>
              <label>Month<select name="month" disabled></select></label>
            </div>
            <div id="custom-period-settings" class="fields" hidden>
              <label>Start date<input name="custom_start" type="date" required disabled></label>
              <label>End date (inclusive)<input name="custom_end" type="date" required disabled></label>
            </div>
            <small id="custom-period-note" role="status" hidden></small>
            <div id="quality-warning" role="status" hidden></div>
            <div class="fields" id="ev-settings" hidden>
              <label id="ev-power" hidden>EV charger limit (kW)
                <input name="ev_power_kw" type="number" min="0.1" max="100" step="0.1" required disabled>
              </label>
            </div>
            <small id="ev-note" hidden>Moves each day’s recorded EV charging into the selected local hours. The home battery does not supply the shifted EV load.</small>
            <div class="setup-note">
              <div id="account-status" role="status">Verifying simulator account…</div>
              <button id="retry-coverage" type="button">Refresh data coverage</button>
              <div id="usage-note" role="status"></div>
              <div id="selection-hint" aria-live="polite">Loading tariff catalogue…</div>
            </div>
            <details id="data-details">
              <summary>Data coverage and period availability</summary>
              <div>
                <small id="coverage-note" role="status">Checking saved data…</small>
                <ul id="period-note" aria-label="Unavailable comparison periods" aria-live="polite"></ul>
              </div>
            </details>
            <details id="battery-settings" class="settings">
              <summary class="settings-toggle">
                <span>Solar, battery and export settings</span><span id="settings-overview"></span>
              </summary>
              <div class="settings-body">
                <label>Battery export strategy<select name="reserve_strategy">
                  <option value="current">Use my Energy Manager settings</option>
                  <option value="maximum_safety">Dynamic reserve – Maximum safety</option>
                  <option value="balanced">Dynamic reserve – Balanced</option>
                  <option value="maximum_export">Dynamic reserve – Maximum export</option>
                </select></label>
                <small id="export-settings-summary">Reading Home Assistant export settings…</small>
                <div class="fields" id="settings"></div>
                <small id="solar-size-note">Solar size uses your existing generation pattern. Changes are estimates only and assume similar panel orientation and conditions.</small>
              </div>
            </details>
          </form>
          <section class="results-area" aria-label="Comparison results" hidden>
            <div id="status" role="status" aria-live="polite"></div>
            <aside id="unavailable" aria-label="Tariffs unavailable for comparison"></aside>
            <div id="results"></div>
          </section>
          <aside class="estimate" aria-label="About this estimate" hidden>
            <p><strong>This is an estimate, not financial advice.</strong> The simulator uses your recorded solar generation, household electricity use and EV charging where available, together with your battery and inverter settings. It models each tariff over the same period. When grid charging is enabled, it favours the cheapest available import rates for battery charging. Battery export is modelled using your export settings, selected reserve strategy, solar forecasts and historical household demand. Your actual bill may differ if your usage, solar generation, tariff rates or system behaviour change.</p>
          </aside>
        </div>
      </ha-card>`;
    this.form = this.shadowRoot.querySelector("form");
    this.shadowRoot.querySelector("#sim-access-retry").addEventListener("click", () => this.requestCoverage(this._hass));
    const postcodeInput = this.shadowRoot.querySelector("#postcode-input");
    postcodeInput.addEventListener("input", () => {
      this.postcodeSaveError = "";
      if (/^\d{4}$/.test(postcodeInput.value)) this.savePostcode();
      else this.updatePostcodeSetup();
    });
    postcodeInput.addEventListener("keydown", event => {
      if (event.key === "Enter") {
        event.preventDefault();
        this.savePostcode();
      }
    });
    this.shadowRoot.querySelector("#postcode-retry").addEventListener("click", () => this.savePostcode());
    this.selectionHint = this.shadowRoot.querySelector("#selection-hint");
    this.status = this.shadowRoot.querySelector("#status");
    this.jobStatus = this.shadowRoot.querySelector("#job-status");
    this.cancelButton = this.shadowRoot.querySelector("#cancel-comparison");
    this.cancelButton.addEventListener("click", () => this.cancelComparison());
    this.accountStatus = this.shadowRoot.querySelector("#account-status");
    this.coverageNote = this.shadowRoot.querySelector("#coverage-note");
    this.retryCoverage = this.shadowRoot.querySelector("#retry-coverage");
    this.retryCoverage.addEventListener("click", () => this.requestCoverage(this._hass));
    const period = this.form.elements.period;
    for (const option of period.options) option.disabled = true;
    period.addEventListener("change", () => this.updateSeasonChoices());
    this.form.elements.season.addEventListener("change", () => this.updateSeasonChoices());
    this.form.elements.season_year.addEventListener("change", () => this.updateSeasonChoices());
    this.form.elements.month_basis.addEventListener("change", () => this.updateSeasonChoices());
    this.form.elements.month.addEventListener("change", () => this.updateSeasonChoices());
    for (const name of ["custom_start", "custom_end"]) {
      this.form.elements[name].addEventListener("change", () => this.updateSeasonChoices());
    }
    this.fields = [
      ["capacity_kwh", "Battery capacity (kWh)", "", "any", "input_number.battery_capacity"],
      ["charge_limit_w", "Charge limit (W)", "", 1, "input_number.battery_charge_power_hardlimit"],
      ["discharge_limit_w", "Discharge limit (W)", "", 1, "input_number.battery_discharge_power_hardlimit"],
      ["export_limit_w", "Export limit (W)", "", 1, "input_number.inverter_export_power_hardlimit"],
      ["min_soc_pct", "Minimum SOC (%)", "", "any"],
      ["max_soc_pct", "Maximum SOC (%)", 100, 1, "input_number.inverter_max_soc"],
      ["target_soc_pct", "Peak target SOC (%)", 100, 1],
      ["grid_import_limit_w", "Grid import limit (W)", 14490, 1]
    ];
    this.editedFields = new Set();
    const settings = this.shadowRoot.querySelector("#settings");
    const solarLabel = document.createElement("label");
    solarLabel.textContent = "Solar array size (kW)";
    const solarInput = document.createElement("input");
    Object.assign(solarInput, {name:"solar_array_kw",type:"number",min:0,max:100,step:0.1,required:true,disabled:true});
    solarInput.addEventListener("input", () => this.editedFields.add("solar_array_kw"));
    solarLabel.append(solarInput);
    settings.append(solarLabel);
    for (const [name, title, value, step] of this.fields) {
      const label = document.createElement("label");
      label.textContent = title;
      const input = document.createElement("input");
      Object.assign(input, { name, type: "number", value, step, min: 0, required: true });
      input.addEventListener("input", () => this.editedFields.add(name));
      label.append(input);
      settings.append(label);
    }
    const charging = document.createElement("label");
    charging.innerHTML = '<span><input name="charging" type="checkbox" checked> Allow grid charging</span>';
    settings.append(charging);
    const dynamicCharging = document.createElement("label");
    dynamicCharging.innerHTML = '<span><input name="dynamic_charging" type="checkbox" disabled> Dynamic charging</span>';
    settings.append(dynamicCharging);
    this.form.elements.dynamic_charging.addEventListener("input", () => this.editedFields.add("dynamic_charging"));
    const dispatchSettingsChanged = () => {
      const batteryGridCharging = this.form.elements.charging.checked;
      const shiftingEv = ["day", "night"].includes(this.form.elements.ev_mode.value);
      this.form.elements.target_soc_pct.disabled = !batteryGridCharging;
      this.form.elements.grid_import_limit_w.disabled = !batteryGridCharging && !shiftingEv;
      this.form.elements.ev_power_kw.disabled = !shiftingEv;
      this.shadowRoot.querySelector("#ev-settings").hidden = !shiftingEv;
      this.shadowRoot.querySelector("#ev-power").hidden = !shiftingEv;
      this.shadowRoot.querySelector("#ev-note").hidden = !shiftingEv;
    };
    this.form.elements.charging.addEventListener("change", dispatchSettingsChanged);
    this.form.elements.ev_mode.addEventListener("change", dispatchSettingsChanged);
    dispatchSettingsChanged();
    this.shadowRoot.querySelector("#tariff-search").addEventListener("input", () => this.filterChoices());
    for (const id of ["#tariff-retailer", "#tariff-type", "#tariff-export-rate"]) {
      this.shadowRoot.querySelector(id).addEventListener("change", () => this.filterChoices());
    }
    this.form.elements.current.addEventListener("change", () => this.updateChoices());
    this.form.addEventListener("submit", event => this.run(event));
    const picker = this.shadowRoot.querySelector("#tariff-picker");
    picker.addEventListener("keydown", event => {
      if (event.key !== "Escape" || !picker.open) return;
      picker.open = false;
      picker.querySelector("summary").focus();
    });
    this.shadowRoot.querySelector(".layout").addEventListener("click", event => {
      if (!picker.contains(event.target)) picker.open = false;
    });
    this.form.addEventListener("invalid", event => {
      const settings = this.shadowRoot.querySelector("#battery-settings");
      if (settings.contains(event.target)) settings.open = true;
    }, true);
    this.form.addEventListener("input", () => this.updateSettingsOverview());
    this.form.elements.reserve_strategy.addEventListener("change", () => this.updateSettingsOverview());
    this.updateSettingsOverview();
    this.observeLayout();
    if (this._hass) this.hass = this._hass;
  }

  connectedCallback() {
    this.observeLayout();
    this.placePlanSummary();
    if (this._hass && this.form) {
      this.hass = this._hass;
    }
  }

  disconnectedCallback() {
    this.resizeObserver?.disconnect();
    clearTimeout(this.postcodeSaveTimer);
    if (this.postcodeSave) {
      this.postcodeSave = null;
      this.postcodeSaveError = "Postcode not confirmed. Please try again.";
    }
    clearTimeout(this.coverageRefreshTimer);
    clearTimeout(this.accountTimer);
    this.coveragePending = false;
    this.accountRequest = null;
    if (this.form) this.setSimulatorAccess(null, "Verifying your Energy Manager subscription…");
  }

  observeLayout() {
    this.resizeObserver?.disconnect();
    const card = this.shadowRoot?.querySelector("ha-card");
    if (!card || typeof ResizeObserver === "undefined") return;
    this.resizeObserver ??= new ResizeObserver(() => this.placePlanSummary());
    this.resizeObserver.observe(card);
  }

  readExportSettings() {
    const state = entity => this._hass?.states?.[entity]?.state;
    const bool = entity => {
      const value = state(entity);
      return value === "on" ? true : value === "off" ? false : null;
    };
    const selected = this.form?.elements?.reserve_strategy?.value ?? "current";
    const strategies = ["maximum_safety","balanced","maximum_export"];
    let dynamic, strategy;
    if (selected === "current") {
      dynamic = bool("input_boolean.dynamic_reserve");
      if (dynamic === null) return null;
      const rawStrategy = state("input_select.dynamic_reserve_strategy");
      strategy = strategies.includes(rawStrategy) ? rawStrategy : null;
    } else if (selected === "configured_reserves") {
      dynamic = false;
      strategy = null;
    } else if (strategies.includes(selected)) {
      dynamic = true;
      strategy = selected;
    } else return null;
    if (dynamic && !strategy) return null;
    const periods = [];
    for (let i = 1; i <= 3; i++) {
      const enabled = bool("input_boolean.other_export_" + i + "_export");
      if (enabled === null) return null;
      const raw = state("input_number.other_export_" + i + "_battery_limit");
      const value = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
      const reserve = Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
      if (enabled && !dynamic && reserve === null) return null;
      periods.push({enabled, reserve_soc_pct:reserve});
    }
    return {dynamic_reserve:dynamic, strategy, periods};
  }

  readDynamicCharging() {
    const state = this._hass?.states?.["input_boolean.dynamic_charging"]?.state;
    if (state !== "on" && state !== "off") return null;
    return this.editedFields?.has("dynamic_charging")
      ? this.form.elements.dynamic_charging.checked : state === "on";
  }

  readSolarScenario() {
    const input = this.form.elements.solar_array_kw;
    const existing = this.solarReferenceKw;
    if (!input || !Number.isFinite(existing) || existing < 0.1 || existing > 100) {
      return this.editedFields?.has("solar_array_kw") ? null : undefined;
    }
    const simulated = input.value === "" ? NaN : Number(input.value);
    if (!Number.isFinite(simulated) || simulated < 0 || simulated > 100) return null;
    if (simulated === existing) return undefined;
    return {existing_kw:existing,simulated_kw:simulated};
  }

  updateSettingsOverview() {
    const value = Number(this.form.elements.capacity_kwh.value);
    const config = this.readExportSettings();
    const labels = {maximum_safety:"Maximum safety", balanced:"Balanced", maximum_export:"Maximum export"};
    const strategy = !config ? "Export settings unavailable" :
      !config.periods.some(p => p.enabled) ? "Battery export off" :
      config.dynamic_reserve ? "Dynamic reserve · " + labels[config.strategy] : "Configured export reserves";
    const dynamicCharging = this.readDynamicCharging();
    const dynamicInput = this.form.elements.dynamic_charging;
    dynamicInput.disabled = dynamicCharging === null;
    dynamicInput.indeterminate = dynamicCharging === null;
    if (dynamicCharging !== null) dynamicInput.checked = dynamicCharging;
    const solarInput = this.form.elements.solar_array_kw;
    const solarSize = solarInput && !solarInput.disabled && solarInput.value !== "" ? Number(solarInput.value) : NaN;
    this.shadowRoot.querySelector("#settings-overview").textContent =
      [Number.isFinite(solarSize) ? new Intl.NumberFormat("en-AU").format(solarSize) + " kW solar" : "", value > 0 ? new Intl.NumberFormat("en-AU").format(value) + " kWh battery" : "", dynamicCharging === null ? "Dynamic charging unavailable" : "Dynamic charging " + (dynamicCharging ? "on" : "off"), strategy].filter(Boolean).join(" · ");
    const summary = this.shadowRoot.querySelector("#export-settings-summary");
    if (summary) summary.textContent = config ?
      strategy + " · " + config.periods.map((p,i) => "Period " + (i+1) + ": " +
        (!p.enabled ? "off" : config.dynamic_reserve ? "dynamic" : p.reserve_soc_pct + "% SOC")).join(" · ") :
      "Check your battery export switches, SOC limits and dynamic reserve settings in Home Assistant.";
  }

  set hass(hass) {
    this._hass = hass;
    this.toggleAttribute("data-em-dark", hass?.themes?.darkMode === true);
    if (!this.form || !hass?.states) return;
    this.checkAccount(hass);
    if (!this.canBrowseSimulator()) return;
    this.updatePostcodeSetup();
    const state = entity => hass.states[entity]?.state;
    const numberState = entity => {
      const value = state(entity);
      return typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
    };
    const actualSolar = numberState("input_number.solar_array_size");
    const solarInput = this.form.elements.solar_array_kw;
    if (solarInput) {
      const available = Number.isFinite(actualSolar) && actualSolar >= 0.1 && actualSolar <= 100;
      this.solarReferenceKw = available ? actualSolar : undefined;
      solarInput.disabled = !available;
      if (available && !this.editedFields.has("solar_array_kw")) solarInput.value = actualSolar;
      else if (!available && !this.editedFields.has("solar_array_kw")) solarInput.value = "";
      const solarNote = this.shadowRoot.querySelector("#solar-size-note");
      if (solarNote) solarNote.textContent = available
        ? "Current array: " + new Intl.NumberFormat("en-AU").format(actualSolar) + " kW. Changes scale recorded generation and forecasts, assuming similar panel orientation and conditions."
        : "Solar size modelling needs an existing solar array with a known capacity.";
    }
    const socFloors = [
      numberState("input_number.inverter_min_soc"),
      numberState("input_number.inverter_reserved_soc_backup")
    ].filter(value => Number.isFinite(value) && value >= 0 && value <= 100);
    const defaults = {
      grid_import_limit_w: state("input_select.em_ev_site_phases") === "3" ? 43470 : 14490,
      min_soc_pct: socFloors.length ? Math.max(...socFloors) : NaN,
      target_soc_pct: Number(this.config.battery?.max_soc_pct ?? state("input_number.inverter_max_soc"))
    };
    for (const [name, , , , entity] of this.fields) {
      if (this.editedFields.has(name)) continue;
      const value = this.config.battery?.[name] ?? (entity ? numberState(entity) : defaults[name]);
      if (Number.isFinite(value)) this.form.elements[name].value = value;
    }
    this.updateSettingsOverview();
    if (this.account === "premium") {
      const response = hass.states["sensor.em_tariff_simulator_result"]?.attributes;
      const payload = this.readResultPayload(response?.payload);
      if (response?.request_id && payload && (!this.requestId || String(response.request_id) === this.requestId ||
          (this.jobId && String(payload.job_id) === this.jobId)) &&
          response.payload !== this.lastPayload) {
        this.requestId = String(payload.existing_request_id ?? response.request_id);
        this.lastPayload = response.payload;
        if (payload.job_id != null) this.jobId = String(payload.job_id);
        this.showResult(payload);
      }
    }
    const distributor = (state("input_select.electricity_distributor") || "").trim();
    const postcode = String(state("input_text.postcode") ?? "");
    if (!this.catalogue && !this.catalogueLoading && !this.catalogueFailed) this.loadCatalogue();
    const currentTariff = state("input_select.other_tariff_plan");
    const currentProvider = state("input_select.electricity_provider");
    const currentTimezone = state("input_text.timezone") || hass.config?.time_zone;
    if (this.catalogue && (distributor !== this.distributor || postcode !== this.postcode || currentTariff !== this.currentTariff ||
        currentProvider !== this.currentProvider || currentTimezone !== this.currentTimezone)) {
      this.filterPlans(distributor);
    }
  }

  hasValidPostcode() {
    return /^\d{4}$/.test(String(this._hass?.states?.["input_text.postcode"]?.state ?? ""));
  }

  updatePostcodeSetup() {
    const setup = this.shadowRoot?.querySelector("#postcode-setup");
    if (!setup) return;
    const input = this.shadowRoot.querySelector("#postcode-input");
    const status = this.shadowRoot.querySelector("#postcode-status");
    const retry = this.shadowRoot.querySelector("#postcode-retry");
    const entity = this._hass?.states?.["input_text.postcode"];
    const valid = this.hasValidPostcode();
    setup.hidden = valid;
    if (valid) {
      clearTimeout(this.postcodeSaveTimer);
      this.postcodeSave = null;
      this.postcodeSaveError = "";
      input.disabled = true;
      input.value = "";
      retry.hidden = true;
      status.textContent = "";
      return;
    }
    const writable = Boolean(entity && entity.state !== "unavailable");
    input.disabled = !writable || Boolean(this.postcodeSave);
    const draftValid = /^\d{4}$/.test(input.value);
    retry.hidden = !writable || !this.postcodeSaveError || !draftValid || Boolean(this.postcodeSave);
    status.textContent = !writable ? "The postcode setting is unavailable. Check your Energy Manager configuration." :
      this.postcodeSave ? "Saving postcode…" :
      this.postcodeSaveError || (input.value && !draftValid ? "Enter exactly four digits (numbers only)." :
        "Enter your four-digit postcode to find available electricity plans.");
    const run = this.form?.querySelector('button[type="submit"]');
    if (run) run.disabled = true;
  }

  async savePostcode() {
    if (!this.canBrowseSimulator()) return;
    const entity = this._hass?.states?.["input_text.postcode"];
    const input = this.shadowRoot?.querySelector("#postcode-input");
    const value = input?.value ?? "";
    if (!entity || entity.state === "unavailable" || this.hasValidPostcode() ||
        this.postcodeSave || !/^\d{4}$/.test(value)) {
      this.updatePostcodeSetup();
      return;
    }
    const request = {};
    this.postcodeSave = request;
    this.postcodeSaveError = "";
    this.updatePostcodeSetup();
    const fail = message => {
      if (this.postcodeSave !== request) return;
      clearTimeout(this.postcodeSaveTimer);
      this.postcodeSave = null;
      this.postcodeSaveError = message;
      this.updatePostcodeSetup();
    };
    this.postcodeSaveTimer = setTimeout(() => fail("Home Assistant hasn't confirmed the postcode. Please try again."), 15000);
    try {
      await this._hass.callService("input_text", "set_value", { entity_id: "input_text.postcode", value });
      // Wait for the actual entity state update before hiding the input or enabling comparisons.
      if (this.postcodeSave === request) this.updatePostcodeSetup();
    } catch {
      fail("Could not save your postcode. Please try again.");
    }
  }

  readResultPayload(payload) {
    if (typeof payload === "string") {
      try {
        payload = JSON.parse(payload);
      } catch {
        return null;
      }
    }
    return payload && typeof payload === "object" ? payload : null;
  }

  canBrowseSimulator() {
    return this.account === "free" || this.account === "premium";
  }

  setSimulatorAccess(tier, message = "") {
    const previousTier = this.account;
    this.account = tier;
    const premium = tier === "premium";
    const browse = this.canBrowseSimulator();
    this.shadowRoot.querySelector("#sim-access").hidden = premium;
    this.shadowRoot.querySelector("#sim-premium-preview").hidden = tier !== "free";
    const note = this.shadowRoot.querySelector("#sim-access-note");
    note.textContent = message;
    note.hidden = !message;
    const retry = this.shadowRoot.querySelector("#sim-access-retry");
    retry.hidden = premium || (!message && tier !== "free");
    retry.disabled = this.coveragePending;
    for (const selector of ["#job-callout", ".results-area"]) {
      this.shadowRoot.querySelector(selector).hidden = !premium;
    }
    this.form.hidden = !browse;
    this.shadowRoot.querySelector(".estimate").hidden = !browse;
    this.form.inert = !browse;
    const run = this.form.querySelector('button[type="submit"]');
    run.textContent = tier === "free" ? "Run comparison · Premium" : "Run comparison";
    if (premium) return;
    this.coverage = null;
    this.periodEligible = false;
    this.usageBlocked = false;
    this.busy = false;
    this.cancelling = false;
    this.requestId = null;
    this.jobId = null;
    this.jobPhase = null;
    this.lastPayload = null;
    for (const timer of [this.submitTimer, this.cancelTimer, this.usageTimer]) clearTimeout(timer);
    this.cancelButton.hidden = true;
    this.jobStatus.textContent = "";
    this.status.textContent = "";
    this.shadowRoot.querySelector("#results").replaceChildren();
    this.shadowRoot.querySelector("#unavailable").replaceChildren();
    this.resultGrid = null;
    this.planPanel = null;
    run.disabled = true;
    this.shadowRoot.querySelector("#usage-note").textContent = "";
    const warning = this.shadowRoot.querySelector("#quality-warning");
    warning.textContent = "";
    warning.hidden = true;
    this.shadowRoot.querySelector("#period-note").replaceChildren();
    this.retryCoverage.hidden = true;
    if (tier === "free") {
      this.accountStatus.textContent = "";
      this.coverageNote.textContent = "Preview only. Actual data coverage and eligible dates are checked when you subscribe to Premium.";
      this.updatePreviewPeriods();
      if (previousTier !== "free") this.updateChoices();
    } else {
      for (const option of this.form.elements.period.options) option.disabled = true;
      this.exportRateBatch = null;
    }
  }

  checkAccount(hass) {
    if (!this.isConnected) return;
    if (!this.accountRequest) {
      this.requestCoverage(hass);
      return;
    }
    if (!this.coveragePending && this.accountAnswered && Date.now() >= this.coverageDueAt &&
        !document.hidden) {
      this.requestCoverage(hass);
      return;
    }
    const sensor = hass.states["sensor.em_tariff_simulator_account"];
    const attrs = sensor?.attributes;
    if (this.accountAnswered || attrs?.request_id !== this.accountRequest) return;
    this.accountAnswered = true;
    this.coveragePending = false;
    this.retryCoverage.disabled = false;
    clearTimeout(this.accountTimer);
    this.scheduleCoverageRefresh();
    const payload = this.readResultPayload(attrs.coverage_json) ?? this.readResultPayload(attrs.payload);
    const tier = payload?.account || attrs.account;
    if (tier === "free" && (sensor.state === "ok" || payload?.code === "premium_required")) {
      this.setSimulatorAccess("free");
      return;
    }
    if (sensor.state !== "ok" || tier !== "premium" || !payload?.periods || typeof payload.periods !== "object") {
      this.coverage = null;
      for (const option of this.form.elements.period.options) option.disabled = true;
      this.showCoverageError(payload?.message === "Invalid API key." ? "Invalid API key." :
        "The simulator could not confirm saved data coverage. Please try again later.");
      this.updateChoices();
      return;
    }
    this.setSimulatorAccess("premium");
    this.coverage = payload;
    this.accountStatus.textContent = payload.quota_available === false
      ? "Could not check remaining runs. The server checks your limit when you submit." : "";
    this.retryCoverage.hidden = false;
    const format = this.tariffDateFormat({ dateStyle: "medium", timeStyle: "short" });
    const start = Date.parse(payload.data_start_utc);
    const end = Date.parse(payload.data_end_utc);
    this.coverageNote.textContent = Number.isFinite(start) && Number.isFinite(end)
      ? "Saved data covers " + format.format(start) + " to " + format.format(end) + "."
      : "No five-minute data is available yet.";
    const historyStart = Date.parse(payload.history_start_utc);
    if (Number.isFinite(historyStart)) {
      this.coverageNote.textContent += " Comparisons use up to one year of history, subject to data availability and quality.";
    }
    this.setUsageLimit(payload.retry_at_utc);
    this.updateSeasonChoices();
  }

  requestCoverage(hass) {
    if (!hass || !this.isConnected || this.coveragePending) return;
    clearTimeout(this.accountTimer);
    clearTimeout(this.coverageRefreshTimer);
    this.coveragePending = true;
    const requestId = "coverage-" + (globalThis.crypto?.randomUUID?.() ?? String(Date.now()));
    this.accountRequest = requestId;
    this.accountAnswered = false;
    this.retryCoverage.hidden = this.account === "free";
    this.retryCoverage.disabled = true;
    this.shadowRoot.querySelector("#sim-access-retry").disabled = true;
    if (this.account !== "premium") {
      const note = this.shadowRoot.querySelector("#sim-access-note");
      note.hidden = false;
      note.textContent = "Verifying your Energy Manager subscription…";
    }
    this.accountStatus.textContent = this.coverage ? "Refreshing saved data coverage…" : "Verifying simulator account…";
    if (!this.coverage && this.account !== "free") this.coverageNote.textContent = "Checking saved data…";
    this.accountTimer = setTimeout(() => {
      if (this.accountRequest === requestId && !this.accountAnswered) {
        this.coveragePending = false;
        this.showCoverageError("The simulator did not respond. Please try again later.");
        this.scheduleCoverageRefresh();
      }
    }, 30000);
    hass.callApi("POST", "events/em_tariff_simulator_request", {
      operation: "account", request_id: requestId
    }).catch(() => {
      if (this.accountRequest !== requestId || this.accountAnswered) return;
      clearTimeout(this.accountTimer);
      this.coveragePending = false;
      this.showCoverageError("Home Assistant could not send the account request.");
      this.scheduleCoverageRefresh();
    });
  }

  scheduleCoverageRefresh() {
    clearTimeout(this.coverageRefreshTimer);
    this.coverageDueAt = Date.now() + 15 * 60 * 1000;
    if (!this.isConnected) return;
    this.coverageRefreshTimer = setTimeout(() => {
      if (this.isConnected && !document.hidden) this.requestCoverage(this._hass);
      else if (this.isConnected) this.scheduleCoverageRefresh();
    }, 15 * 60 * 1000);
  }

  showCoverageError(message) {
    this.setSimulatorAccess(null, message);
    this.accountStatus.textContent = message;
    this.coverageNote.textContent = this.coverage ? "Last saved coverage may be out of date." : "Saved data coverage is unavailable.";
    this.retryCoverage.hidden = false;
    this.retryCoverage.disabled = false;
  }

  setUsageLimit(retryAt) {
    clearTimeout(this.usageTimer);
    const retry = Date.parse(retryAt);
    this.usageBlocked = Number.isFinite(retry) && retry > Date.now();
    const note = this.shadowRoot.querySelector("#usage-note");
    note.textContent = this.usageBlocked ? "Your next comparison is available " +
      this.tariffDateFormat({ dateStyle: "medium", timeStyle: "short" }).format(retry) + "." : "";
    if (this.usageBlocked) this.usageTimer = setTimeout(() => this.setUsageLimit(retryAt), retry - Date.now());
    this.updateChoices();
  }

  localDateKey(instant) {
    const parts = this.tariffDateFormat({year:"numeric", month:"2-digit", day:"2-digit"}).formatToParts(instant);
    const get = type => parts.find(part => part.type === type).value;
    return get("year") + "-" + get("month") + "-" + get("day");
  }

  shiftDateKey(day, days) {
    const value = Date.parse(day + "T00:00:00Z");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(value) ||
        new Date(value).toISOString().slice(0,10) !== day) return "";
    return new Date(value + days * 86400000).toISOString().slice(0,10);
  }

  localMidnightUtc(day) {
    if (!this.shiftDateKey(day, 0)) return NaN;
    const target = Date.parse(day + "T00:00:00Z");
    const format = this.tariffDateFormat({year:"numeric", month:"2-digit", day:"2-digit",
      hour:"2-digit", minute:"2-digit", second:"2-digit", hourCycle:"h23"});
    let instant = target;
    for (let i = 0; i < 4; i++) {
      const parts = Object.fromEntries(format.formatToParts(instant).map(p => [p.type, p.value]));
      const represented = Date.UTC(Number(parts.year), Number(parts.month)-1, Number(parts.day),
        Number(parts.hour), Number(parts.minute), Number(parts.second));
      const difference = target - represented;
      if (!difference) return instant;
      instant += difference;
    }
    return NaN;
  }

  customDateBounds(preview = false) {
    const yesterday = this.shiftDateKey(this.localDateKey(Date.now()), -1);
    if (preview) return {min:this.shiftDateKey(yesterday,-364), max:yesterday};
    if (this.coverage?.simulator_reason) return {reason:this.coverage.simulator_reason};
    const first = Date.parse(this.coverage?.data_start_utc);
    const last = Date.parse(this.coverage?.data_end_utc);
    const history = Date.parse(this.coverage?.history_start_utc);
    if (![first,last,history].every(Number.isFinite) || last <= Math.max(first,history))
      return {reason:"No saved data is available for a custom period."};
    const min = this.localDateKey(Math.max(first,history));
    const max = [yesterday, this.localDateKey(last-1)].sort()[0];
    return min <= max ? {min,max} : {reason:"No completed dates are available."};
  }

  validateCustomRange(bounds = this.customDateBounds()) {
    const {custom_start:start, custom_end:end} = this.form.elements;
    if (bounds.reason) return {available:false, reason:bounds.reason};
    if (!this.shiftDateKey(start.value,0) || !this.shiftDateKey(end.value,0))
      return {available:false, reason:"Select a start and end date."};
    if (start.value > end.value)
      return {available:false, reason:"End date must be on or after the start date."};
    if (start.value < bounds.min || end.value > bounds.max)
      return {available:false, reason:"Select dates within your available history."};
    const startUtc = this.localMidnightUtc(start.value);
    const endUtc = this.localMidnightUtc(this.shiftDateKey(end.value,1));
    if (![startUtc,endUtc].every(Number.isFinite) || startUtc >= endUtc ||
        endUtc - startUtc > 366 * 86400000)
      return {available:false, reason:"Select a period of up to 366 days."};
    return {available:true, start_utc:new Date(startUtc).toISOString().replace(".000Z", "Z"), end_utc:new Date(endUtc).toISOString().replace(".000Z", "Z")};
  }

  updateCustomDateFields(bounds, preview = false) {
    const {period, custom_start:start, custom_end:end} = this.form.elements;
    const active = period.value === "custom";
    this.shadowRoot.querySelector("#custom-period-settings").hidden = !active;
    const note = this.shadowRoot.querySelector("#custom-period-note");
    note.hidden = !active;
    start.disabled = end.disabled = !active;
    if (!active) return;
    if (!bounds.reason) {
      for (const input of [start,end]) {
        input.min = bounds.min;
        input.max = bounds.max;
      }
      if (!start.value && !end.value) {
        start.value = [bounds.min, this.shiftDateKey(bounds.max,-6)].sort().pop();
        end.value = bounds.max;
      }
    }
    const range = this.validateCustomRange(bounds);
    note.textContent = range.available
      ? preview ? "Preview only." : "Data availability and quality are checked when you run the comparison."
      : range.reason;
    return range;
  }

  updatePreviewPeriods() {
    const { period, season, season_year: year, month_basis: basis, month } = this.form.elements;
    for (const option of period.options) {
      option.dataset.label ??= option.textContent;
      option.textContent = option.dataset.label;
      option.disabled = false;
    }
    if (!period.value) period.selectedIndex = 0;
    const seasonal = period.value === "season";
    const monthly = period.value === "month";
    this.shadowRoot.querySelector("#season-settings").hidden = !seasonal;
    this.shadowRoot.querySelector("#month-settings").hidden = !monthly;
    season.disabled = year.disabled = !seasonal;
    basis.disabled = month.disabled = !monthly;
    this.updateCustomDateFields(this.customDateBounds(true), true);
    // These dates demonstrate the controls only. No coverage or actual period
    // eligibility is implied; the server returns that only to Premium users.
    const now = new Date();
    if (seasonal) {
      for (const option of season.options) option.disabled = false;
      if (!season.value) season.selectedIndex = 0;
      const selected = year.value;
      const currentYear = now.getFullYear();
      const years = [currentYear, currentYear - 1];
      year.replaceChildren(...years.map(y => new Option(season.value === "summer" ? y + "–" + (y + 1) : String(y), String(y))));
      year.value = years.map(String).includes(selected) ? selected : String(years[0]);
    }
    if (monthly) {
      for (const option of basis.options) {
        option.disabled = false;
        option.textContent = option.value === "billing" ? "Billing period" : "Calendar month";
      }
      if (!basis.value) basis.selectedIndex = 0;
      const selected = month.value;
      const fmt = new Intl.DateTimeFormat("en-AU", {month:"long",year:"numeric",timeZone:"UTC"});
      const options = Array.from({length:12}, (_,i) => {
        const date = new Date(Date.UTC(now.getFullYear(), now.getMonth() - i - 1, 1));
        const key = date.getUTCFullYear() + "-" + String(date.getUTCMonth() + 1).padStart(2,"0");
        const label = fmt.format(date);
        return new Option(basis.value === "billing" ? "Period ending " + label : label,key);
      });
      month.replaceChildren(...options);
      month.value = options.some(o=>o.value===selected) ? selected : options[0].value;
    }
    this.periodEligible = false;
  }

  updateSeasonChoices() {
    if (this.account === "free") {
      this.updatePreviewPeriods();
      return;
    }
    if (!this.coverage) return;
    const { period, season, season_year: year, month_basis: basis, month } = this.form.elements;
    const seasons = this.coverage.seasons ?? {};
    const seasonAvailable = Object.values(seasons).some(years => years.length);
    const reasons = new Map();
    const customBounds = this.customDateBounds();
    for (const option of period.options) {
      option.dataset.label ??= option.textContent;
      const state = this.coverage.periods[option.value];
      const reason = option.value === "season"
        ? this.account !== "premium" ? "Premium only." :
          seasonAvailable ? "" : this.coverage.simulator_reason || this.coverage.season_reason || "No completed season meets data-quality requirements."
        : option.value === "custom" ? customBounds.reason || ""
        : state?.available ? "" : state?.reason || "Unavailable.";
      option.disabled = Boolean(reason);
      option.textContent = option.dataset.label + (reason ? " · " + reason : "");
      if (reason) {
        if (!reasons.has(reason)) reasons.set(reason, []);
        reasons.get(reason).push(option.dataset.label);
      }
    }
    if (!period.value || period.selectedOptions[0]?.disabled) {
      const first = [...period.options].find(choice => !choice.disabled);
      if (first) period.value = first.value;
      else period.selectedIndex = -1;
    }
    const notes = this.shadowRoot.querySelector("#period-note");
    const bullets = [...reasons].map(([reason, labels]) => {
      const item = document.createElement("li");
      const periods = document.createElement("strong");
      periods.textContent = labels.join(", ");
      item.append(periods, " — " + reason);
      return item;
    });
    notes.replaceChildren(...bullets);
    const seasonal = period.value === "season";
    this.shadowRoot.querySelector("#season-settings").hidden = !seasonal;
    season.disabled = !seasonal;
    year.disabled = !seasonal;
    if (seasonal) {
      for (const choice of season.options) choice.disabled = !seasons[choice.value]?.length;
      if (season.selectedOptions[0]?.disabled) season.value = [...season.options].find(choice => !choice.disabled).value;
      const current = year.value;
      const choices = this.coverage.season_quality?.[season.value];
      const years = choices ? Object.keys(choices).sort((a,b)=>Number(b)-Number(a)) : seasons[season.value].map(String);
      year.replaceChildren(...years.map(value => {
        const label = season.value === "summer" ? value + "–" + (Number(value)+1) : value;
        const q = choices?.[value];
        const option = new Option(label + (q && !q.available ? " · " + q.reason : ""),value);
        option.disabled = Boolean(q && !q.available);
        return option;
      }));
      year.value = years.includes(current) && ![...year.options].find(o=>o.value===current)?.disabled ? current : [...year.options].find(o=>!o.disabled)?.value || "";
    }
    const monthly = period.value === "month";
    this.shadowRoot.querySelector("#month-settings").hidden = !monthly;
    basis.disabled = month.disabled = !monthly;
    let q = this.coverage.periods[period.value];
    if (seasonal) q = this.coverage.season_quality?.[season.value]?.[year.value];
    if (monthly) {
      const months = this.coverage.months || {};
      for(const option of basis.options) {
        option.disabled = !months[option.value]?.some(m=>m.available);
        option.textContent = option.value === "billing" ? "Billing period" + (!this.coverage.billing_day ? " · No billing day configured" : "") : "Calendar month";
      }
      if(basis.selectedOptions[0]?.disabled) basis.value = [...basis.options].find(o=>!o.disabled)?.value || "";
      const selected = month.value;
      const rows = months[basis.value] || [];
      const fmt = this.tariffDateFormat({day:"numeric",month:"short",year:"numeric"});
      month.replaceChildren(...rows.map(m=>{
        const label = basis.value === "billing" ? fmt.format(new Date(m.start_utc)) + " – " + fmt.format(new Date(Date.parse(m.end_utc)-1)) : m.label;
        const option = new Option(label + (!m.available ? " · " + m.reason : ""),m.key);
        option.disabled = !m.available;
        return option;
      }));
      month.value = rows.some(m=>m.key===selected && m.available) ? selected : rows.find(m=>m.available)?.key || "";
      q = rows.find(m=>m.key===month.value);
    }
    const customRange = this.updateCustomDateFields(customBounds);
    if (period.value === "custom") q = customRange;
    this.periodEligible = Boolean(period.value && (q ? q.available : seasonal && year.value));
    const warning = this.shadowRoot.querySelector("#quality-warning");
    const warnings = q?.warnings || [];
    warning.textContent = this.coverage.simulator_reason || (warnings.length ? "Data-quality notice: " + warnings.join(" ") : "");
    warning.dataset.blocking = String(Boolean(this.coverage.simulator_reason));
    warning.hidden = !warning.textContent;
    this.updateChoices();
  }

  async loadCatalogue() {
    if (!this.canBrowseSimulator()) return;
    this.catalogueLoading = true;
    try {
      const ref = await fetch("https://api.github.com/repos/ha-energymanager/energy-manager-tariffs/git/ref/heads/main-v2",
        { cache: "no-cache" });
      if (!ref.ok) throw new Error("Could not check the latest tariff catalogue.");
      const { object } = await ref.json();
      if (!/^[a-f0-9]{40}$/i.test(object?.sha || "")) throw new Error("Invalid tariff catalogue revision.");
      const response = await fetch("https://raw.githubusercontent.com/ha-energymanager/energy-manager-tariffs/" +
        object.sha + "/tariffs/index.json");
      if (!response.ok) throw new Error("Could not load the tariff catalogue.");
      const index = await response.json();
      if (index.format !== "energy_manager_tariff_index" || index.version !== 2 || !Array.isArray(index.plans)) {
        throw new Error("Invalid tariff catalogue.");
      }
      const postcodeResponse = await fetch("https://raw.githubusercontent.com/ha-energymanager/energy-manager-tariffs/" +
        object.sha + "/postcodes.json");
      this.postcodes = {};
      if (postcodeResponse.ok) {
        const lookup = await postcodeResponse.json();
        if (lookup.format !== "energy_manager_postcodes" || lookup.version !== 1 || !lookup.postcodes || typeof lookup.postcodes !== "object") {
          throw new Error("Invalid postcode lookup.");
        }
        this.postcodes = lookup.postcodes;
      } else if (postcodeResponse.status !== 404) {
        throw new Error("Could not load postcode lookup.");
      }
      if (this.catalogueCommit !== object.sha) {
        this.exportRateCache = new Map();
        this.exportRateBatch = null;
      }
      this.catalogueCommit = object.sha;
      this.catalogue = index.plans;
      if (this.canBrowseSimulator()) this.filterPlans((this._hass.states["input_select.electricity_distributor"]?.state || "").trim());
    } catch (error) {
      this.catalogueFailed = true;
      this.selectionHint.textContent = "";
      this.status.textContent = "Could not load the tariff catalogue. Please try again later.";
    } finally {
      this.catalogueLoading = false;
    }
  }

  displayPlanName(name, plans = this.plans) {
    const parts = this.planNameParts(name);
    return parts.region && parts.region === this.commonPlanRegion(plans) ? parts.name :
      String(name).replace(/\s+-\s+\d{4}-\d{2}-\d{2}$/, "");
  }

  commonPlanRegion(plans) {
    if (!Array.isArray(plans) || !plans.length) return null;
    const regions = plans.map(plan => this.planNameParts(plan.label ?? plan.name).region);
    return regions[0] && regions.every(region => region === regions[0]) ? regions[0] : null;
  }

  planLinks(row) {
    const fullLabel = String(row.name ?? "");
    const catalogue = this.catalogue || [];
    const safeFile = /^(?:ACT|NSW|QLD|SA|TAS|VIC)\/[A-Za-z0-9][A-Za-z0-9_-]{0,199}\.json$/;
    const explicitFile = typeof row.plan_id === "string" && safeFile.test(row.plan_id) ? row.plan_id : "";
    const matches = catalogue.filter(plan => plan.label === fullLabel);
    const plan = explicitFile ? catalogue.find(plan => plan.file === explicitFile) :
      matches.length === 1 ? matches[0] : undefined;
    const file = explicitFile || plan?.file || "";
    if (!safeFile.test(file)) return [];
    const state = file.split("/")[0];
    const postcode = String(this._hass?.states?.["input_text.postcode"]?.state ?? this.postcode ?? "").trim();
    const postcodeValid = /^\d{4}$/.test(postcode);
    const q = postcodeValid ? "?postcode=" + encodeURIComponent(postcode) : "";
    const links = [{
      label: "View plan details",
      url: "https://ha-energymanager.github.io/energy-manager-tariffs/#/plan/" +
        file.split("/").map(encodeURIComponent).join("/") + q
    }];
    const labelCode = /\(([A-Z0-9]{5,48})(?: FiT \w+)?\)$/.exec(this.planNameParts(fullLabel).name)?.[1];
    const planCode = plan?.plan_id || (labelCode && file.includes("-" + labelCode + "-") ? labelCode : "");
    if (["ACT","NSW","QLD","SA","TAS"].includes(state) && /^[A-Z0-9]{5,48}$/.test(planCode) && /\d/.test(planCode)) {
      links.push({
        label: "Energy Made Easy plan",
        url: "https://www.energymadeeasy.gov.au/plan?id=" + encodeURIComponent(planCode) +
          (postcodeValid ? "&postcode=" + encodeURIComponent(postcode) : "")
      });
    }
    return links;
  }

  filterPlans(distributor) {
    if (!this.canBrowseSimulator()) return;
    this.distributor = distributor;
    this.postcode = String(this._hass.states["input_text.postcode"]?.state ?? "");
    const postcodeNetworks = /^\d{4}$/.test(this.postcode) ? this.postcodes?.[this.postcode] : null;
    const postcodeMismatch = postcodeNetworks && !Object.keys(postcodeNetworks).some(network => network.toLowerCase() === distributor.toLowerCase());
    const matching = this.catalogue.filter(plan => this.hasValidPostcode() && emTariffEligiblePlan(plan, distributor, this.postcode, postcodeNetworks) &&
      /^(?:(?:NSW|ACT|VIC|QLD|SA|TAS)\/)?[A-Za-z0-9][A-Za-z0-9_-]{0,199}\.json$/.test(plan.file) && !/\s/.test(plan.file));
    const currentLabel = this._hass.states["input_select.other_tariff_plan"]?.state;
    this.currentTariff = currentLabel;
    this.currentProvider = this._hass.states["input_select.electricity_provider"]?.state;
    this.currentTimezone = this._hass.states["input_text.timezone"]?.state || this._hass.config?.time_zone;
    const wholesale = ["amber electric", "localvolts"].includes(String(this.currentProvider).trim().toLowerCase());
    const current = wholesale ? undefined : matching.find(plan => plan.label === currentLabel);
    const states = [...new Set(matching.map(plan => plan.state).filter(Boolean))];
    const timezoneState = {
      "Australia/Brisbane": "QLD", "Australia/Sydney": "NSW", "Australia/Melbourne": "VIC",
      "Australia/Adelaide": "SA", "Australia/Hobart": "TAS", "Australia/Canberra": "ACT"
    }[this.currentTimezone];
    const state = current?.state ?? (states.length === 1 ? states[0] :
      states.includes(timezoneState) ? timezoneState : null);
    this.plans = state ? matching.filter(plan => plan.state === state)
      .sort((a, b) => a.label.localeCompare(b.label)) : [];
    const location = this.shadowRoot.querySelector("#tariff-location");
    const area = [state, distributor].filter(Boolean).join(" · ");
    location.textContent = /^\d{4}$/.test(this.postcode)
      ? area + " · Postcode " + this.postcode + (postcodeMismatch ? " (check distributor)" : !postcodeNetworks ? " (postcode not verified)" : "")
      : area + " · Set your postcode in Energy Manager to refine available plans.";
    if (state && this.hasValidPostcode() && !postcodeMismatch) {
      location.textContent += " · " + this.plans.length + " compatible plans";
    }
    this.planAvailabilityNotice = !this.hasValidPostcode() ? "Enter your postcode to see available tariffs." :
      postcodeMismatch ? "Your postcode does not match your configured electricity distributor." :
      !this.plans.length ? (states.length > 1 ? "Select your current plan in Other tariff settings to identify your state." :
        "No compatible plans match your Home Assistant electricity distributor and postcode.") : "";
    const retailer = this.shadowRoot.querySelector("#tariff-retailer");
    const selectedRetailer = retailer.value;
    const retailers = [...new Set(this.plans.map(plan => plan.provider).filter(Boolean))].sort((a,b) => a.localeCompare(b));
    retailer.replaceChildren(new Option("All retailers", ""), ...retailers.map(name => new Option(name, name)));
    retailer.value = retailers.includes(selectedRetailer) ? selectedRetailer : "";
    this.form.elements.current.replaceChildren(new Option("Select current tariff", ""),
      new Option("Wholesale (not compared)", "wholesale"),
      ...this.plans.map(plan => new Option(this.displayPlanName(plan.label), plan.file)));
    this.form.elements.current.value = wholesale ? "wholesale" : current?.file || "";
    this.updateChoices();

  }

  updateChoices() {
    const container = this.shadowRoot.querySelector("#alternatives");
    const selected = new Set([...container.querySelectorAll("input:checked")].map(input => input.value));
    container.replaceChildren();
    const maximum = this.canBrowseSimulator() ? 4 : 0;
    const refresh = () => {
      const checked = container.querySelectorAll("input:checked").length;
      for (const input of container.querySelectorAll("input")) input.disabled = !maximum || (!input.checked && checked >= maximum);
      this.shadowRoot.querySelector("#tariff-selection").textContent =
        maximum ? checked + "/" + maximum + " selected" : "Account tier pending";
      const current = this.form.elements.current.value;
      this.form.querySelector('button[type="submit"]').disabled = !this.hasValidPostcode() || this.busy || this.usageBlocked || !checked || !current || this.account !== "premium" || !this.coverage || !this.form.elements.period.value || !this.periodEligible;
      this.selectionHint.textContent = this.busy ? "" : this.planAvailabilityNotice ||
        (!current ? "Select your current tariff." :
          !checked ? "Choose at least one plan under Alternative tariffs." :
            current === "wholesale" ? "Wholesale tariffs are not replayed. Only the selected alternatives will be estimated." : "");
    };
    let restored = 0;
    for (const plan of this.plans || []) {
      if (plan.file === this.form.elements.current.value) continue;
      const label = document.createElement("label");
      const text = document.createElement("span");
      const input = document.createElement("input");
      const checked = selected.has(plan.file) && restored < maximum;
      if (checked) restored++;
      Object.assign(input, { type: "checkbox", value: plan.file, checked });
      input.dataset.label = this.displayPlanName(plan.label);
      label.dataset.search = String(plan.label).toLowerCase();
      label.dataset.retailer = plan.provider || "";
      const types = Array.isArray(plan.plan_types) ? plan.plan_types.map(type => String(type).trim().toLowerCase()) : [];
      if (!types.includes("ev plan") && /\b(?:EV|electric vehicle)\b/i.test(plan.plan || plan.label)) types.push("ev plan");
      label.dataset.types = JSON.stringify(types);
      input.addEventListener("change", () => { refresh(); this.filterChoices(); });
      text.append(input, " " + input.dataset.label);
      label.append(text);
      container.append(label);
    }
    refresh();
    this.filterChoices();
  }

  filterChoices() {
    if (!this.canBrowseSimulator()) return;
    const search = this.shadowRoot.querySelector("#tariff-search").value.trim().toLowerCase();
    const options = [...this.shadowRoot.querySelectorAll("#alternatives label")];
    const retailer = this.shadowRoot.querySelector("#tariff-retailer").value;
    const type = this.shadowRoot.querySelector("#tariff-type").value;
    const minimumExportRate = Number(this.shadowRoot.querySelector("#tariff-export-rate").value);
    const exportNote = this.shadowRoot.querySelector("#tariff-export-note");
    const plansByFile = new Map((this.plans || []).map(plan => [plan.file, plan]));
    const missing = [];
    let unknown = 0;
    let retained = 0;
    for (const option of options) {
      const input = option.querySelector("input");
      const matches = option.dataset.search.includes(search) &&
        (!retailer || option.dataset.retailer === retailer) &&
        (!type || JSON.parse(option.dataset.types).includes(type));
      let exportMatches = true;
      if (matches && minimumExportRate > 0) {
        const plan = plansByFile.get(input.value);
        const indexedRate = plan?.max_export_rate;
        const rate = typeof indexedRate === "number" && Number.isFinite(indexedRate) && indexedRate >= 0
          ? indexedRate : this.exportRateCache.get(input.value);
        exportMatches = typeof rate === "number" && rate >= minimumExportRate;
        if (rate === undefined) missing.push(input.value);
        else if (rate === null) unknown++;
      }
      option.hidden = !(matches && exportMatches) && !input.checked;
      if (input.checked && !(matches && exportMatches) && minimumExportRate > 0) retained++;
    }
    const note = [];
    if (minimumExportRate > 0) {
      note.push("Highest feed-in rate; time and export caps may apply.");
      if (missing.length > 40) {
        note.push("Export rates are unavailable in the index for " + missing.length + " plans. Narrow the retailer or plan type to check them.");
      } else if (missing.length) {
        note.push("Checking export rates…");
        if (!this.exportRateBatch) this.loadExportRates(missing);
      }
      if (unknown) note.push(unknown + " plan(s) with unverified export rates are not shown unless selected.");
      if (retained) note.push("Previously selected tariffs remain selected.");
    }
    exportNote.textContent = note.join(" ");
    exportNote.hidden = !note.length;
    this.shadowRoot.querySelector("#tariff-no-matches").hidden =
      missing.length > 0 || options.some(option => !option.hidden);
  }

  async loadExportRates(files) {
    const revision = this.catalogueCommit;
    const cache = this.exportRateCache;
    if (!/^[a-f0-9]{40}$/i.test(revision || "") || this.exportRateBatch || files.length > 40) return;
    const eligible = new Set((this.plans || []).map(plan => plan.file));
    const queue = [...new Set(files)].filter(file => eligible.has(file) && !cache.has(file));
    const batch = {};
    this.exportRateBatch = batch;
    try {
      const worker = async () => {
        while (queue.length && this.exportRateBatch === batch && this.catalogueCommit === revision) {
          const file = queue.shift();
          try {
            const url = "https://raw.githubusercontent.com/ha-energymanager/energy-manager-tariffs/" +
              revision + "/tariffs/" + file.split("/").map(encodeURIComponent).join("/");
            const response = await fetch(url, typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
              ? {signal: AbortSignal.timeout(15000)} : {});
            if (!response.ok) throw new Error("Tariff download failed");
            cache.set(file, emTariffMaxExportRate(await response.json()));
          } catch {
            cache.set(file, null);
          }
        }
      };
      await Promise.all(Array.from({length: Math.min(5, queue.length)}, worker));
    } finally {
      if (this.exportRateBatch === batch) {
        this.exportRateBatch = null;
        this.filterChoices();
      }
    }
  }

  async run(event) {
    event.preventDefault();
    if (this.account !== "premium") return;
    const planIds = [...this.shadowRoot.querySelectorAll("#alternatives input:checked")].map(input => input.value);
    if (!this.hasValidPostcode() || this.busy || this.usageBlocked || this.account !== "premium" || !this.coverage || !this.form.elements.period.value || !this.periodEligible || !this.catalogueCommit || !planIds.length || !this.form.reportValidity()) return;
    const values = new FormData(this.form);
    const customRange = values.get("period") === "custom" ? this.validateCustomRange() : null;
    if (customRange && !customRange.available) {
      this.updateSeasonChoices();
      return;
    }
    // Do not submit a billing window different from the one displayed.
    if (values.get("period") === "month" && values.get("month_basis") === "billing") {
      const day = Number(this._hass?.states?.["input_number.billing_day"]?.state);
      if (Number.isInteger(day) && day >= 1 && day <= 31 && day !== Number(this.coverage.billing_day)) {
        this.requestCoverage(this._hass);
        this.status.textContent = "Your billing day has changed. Please review the refreshed period and try again.";
        return;
      }
    }
    const currentPlan = values.get("current");
    const eligibleFiles = new Set((this.plans || []).map(plan => plan.file));
    if (planIds.some(file => !eligibleFiles.has(file)) || (currentPlan !== "wholesale" && !eligibleFiles.has(currentPlan))) {
      this.updateChoices();
      this.showResult({status: "error", message: "Select compatible tariffs for your postcode and distributor."});
      return;
    }
    if (!currentPlan) {
      this.showResult({status: "error", message: "Select your current tariff."});
      return;
    }
    const battery = Object.fromEntries(this.fields.slice(0, 6).map(([name]) => [name, Number(values.get(name))]));
    const solar = this.readSolarScenario();
    if (solar === null) {
      this.shadowRoot.querySelector("#battery-settings").open = true;
      this.showResult({status:"error",message:"Check your solar array size and try again."});
      return;
    }
    const exportSettings = this.readExportSettings();
    if (!exportSettings) {
      this.shadowRoot.querySelector("#battery-settings").open = true;
      this.showResult({status:"error", message:"Check your Home Assistant battery export settings and try again."});
      return;
    }
    const dynamicCharging = this.readDynamicCharging();
    if (dynamicCharging === null) {
      this.shadowRoot.querySelector("#battery-settings").open = true;
      this.showResult({status:"error", message:"Home Assistant Dynamic Charging setting is unavailable. Check input_boolean.dynamic_charging and try again."});
      return;
    }
    this.jobId = null;
    const randomBytes = crypto.getRandomValues(new Uint8Array(16));
    const hex = Array.from(randomBytes, byte => byte.toString(16).padStart(2, "0")).join("");
    const requestId = "em-" + BigInt("0x" + hex).toString().padStart(39, "0");
    this.requestId = requestId;
    this.busy = true;
    this.form.querySelector('button[type="submit"]').disabled = true;
    this.selectionHint.textContent = "";
    this.status.textContent = "";
    this.showResult({status: "submitting"});
    clearTimeout(this.submitTimer);
    this.submitTimer = setTimeout(() => {
      if (this.requestId === requestId && this.jobPhase === "submitting") {
        this.showResult({status: "submit_unknown", message: "Waiting for confirmation. The simulator will keep checking this request."});
      }
    }, 20000);
    try {
      await this._hass.callApi("POST", "events/em_tariff_simulator_request", {
        request_id: this.requestId,
        request: {
          plan_ids: planIds, current_plan_id: currentPlan,
          response_format: "dashboard", catalogue_commit: this.catalogueCommit,
          scheduled_export: exportSettings.periods.some(p => p.enabled), export_settings: exportSettings, battery,
          dynamic_charging: dynamicCharging,
          ...(solar ? {solar} : {}),
          ev: {
            mode: values.get("ev_mode"),
            ...(values.has("ev_power_kw") ? { power_kw: Number(values.get("ev_power_kw")),
              site_import_limit_w: Number(values.get("grid_import_limit_w")) } : {})
          },
          ...(customRange ? {start_utc:customRange.start_utc, end_utc:customRange.end_utc}
            : values.get("period") ? { period: values.get("period") } : {}),
          ...(values.get("period") === "season" ? {
            season: values.get("season"), season_year: Number(values.get("season_year"))
          } : {}),
          ...(values.get("period") === "month" ? {
            month: values.get("month"), month_basis: values.get("month_basis")
          } : {}),
          ...(values.has("charging") ? { charging: {
            target_soc_pct: Number(values.get("target_soc_pct")),
            grid_import_limit_w: Number(values.get("grid_import_limit_w"))
          } } : {})
        }
      });
      if (this.requestId === requestId && this.jobPhase === "submitting" && !this.cancelling) {
        this.jobStatus.textContent = "Waiting for the simulator to accept your comparison…";
      }
    } catch (error) {
      if (this.requestId === requestId && this.jobPhase === "submitting") {
        this.showResult({status: "submit_unknown", message: "Submission could not be confirmed."});
      }
    }
  }

  async cancelComparison() {
    if (this.account !== "premium" || !this.requestId || this.cancelling || this.jobPhase === "running") return;
    this.cancelling = true;
    this.cancelButton.disabled = true;
    this.jobStatus.textContent = "Cancelling comparison…";
    const requestId = this.requestId;
    clearTimeout(this.cancelTimer);
    this.cancelTimer = setTimeout(() => {
      if (this.requestId === requestId && this.cancelling) {
        this.showResult({status: "cancel_error", message: "Cancellation has not been confirmed. You can retry."});
      }
    }, 20000);
    try {
      await this._hass.callApi("POST", "events/em_tariff_simulator_request", {
        operation: "cancel", request_id: requestId, job_id: this.jobId
      });
    } catch {
      if (this.requestId === requestId && this.cancelling) {
        this.showResult({status: "cancel_error", message: "Could not send the cancellation. You can retry."});
      }
    }
  }

  showResult(result) {
    if (!result || typeof result !== "object" || this.account !== "premium") return;
    if (result.code === "premium_required" || result.account === "free") {
      this.setSimulatorAccess("free");
      this.requestCoverage(this._hass);
      return;
    }
    if (result.retry_at_utc) this.setUsageLimit(result.retry_at_utc);
    if (result.status === "cancelling") {
      this.busy = true;
      this.cancelling = true;
      this.cancelButton.hidden = false;
      this.cancelButton.disabled = true;
      this.jobStatus.textContent = "Cancelling comparison…";
      this.updateChoices();
      clearTimeout(this.cancelTimer);
      const requestId = this.requestId;
      this.cancelTimer = setTimeout(() => {
        if (this.requestId === requestId && this.cancelling) {
          this.showResult({status: "cancel_error", message: "Cancellation has not been confirmed. You can retry."});
        }
      }, 20000);
      return;
    }
    if (result.status === "cancel_error") {
      clearTimeout(this.cancelTimer);
      this.cancelling = false;
      this.busy = true;
      this.cancelButton.hidden = false;
      this.cancelButton.disabled = false;
      this.jobStatus.textContent = result.message;
      this.updateChoices();
      return;
    }
    if (this.cancelling && ["submitting", "submit_unknown", "queued"].includes(result.status)) return;
    if (result.status !== "submitting") clearTimeout(this.submitTimer);
    clearTimeout(this.cancelTimer);
    this.cancelling = false;
    this.cancelButton.disabled = false;
    this.jobPhase = result.status;
    this.cancelButton.hidden = !["submitting", "submit_unknown", "queued"].includes(result.status);
    if (result.status === "submitting" || result.status === "submit_unknown") {
      this.busy = true;
      this.updateChoices();
      this.jobStatus.textContent = result.message || "Waiting for the simulator to accept your comparison…";
      return;
    }
    if (result.status === "running" || result.status === "queued") {
      this.busy = true;
      this.updateChoices();
      const progress = result.progress;
      this.jobStatus.textContent = result.status === "queued" ? "Comparison queued · You can leave this page and return for the result." :
        progress?.total > 0 ? "Running comparison · " + progress.processed + "/" + progress.total + " tariffs processed" :
          "Running comparison…";
      if (result.message) this.jobStatus.textContent += " " + result.message;
      return;
    }
    this.busy = false;
    this.jobStatus.textContent = result.status === "cancelled" ? "Comparison cancelled." : "";
    this.updateChoices();
    if (result.status === "cancelled") return;
    const unavailable = result.unavailable_plans || [];
    this.renderUnavailable(unavailable);
    const out = this.shadowRoot.querySelector("#results");
    out.replaceChildren();
    this.resultGrid = null;
    this.planPanel = null;
    if (result.intervals_present === 0 && result.intervals_expected > 0) {
      this.status.textContent = "No data found for the selected date range.";
      return;
    }
    if (unavailable.length && !result.rankings?.length) {
      this.status.textContent = result.message || "No selected tariffs could be replayed.";
      return;
    }
    if (!result.rankings?.length) {
      this.status.textContent = result.message || "No comparable tariffs were returned.";
      return;
    }
    this.status.textContent = "";
    if (result.status === "partial") {
      this.status.textContent = result.rankings.length === 1
        ? "Only one tariff returned a result. There is no ranking to compare."
        : "Partial result. Some tariffs could not be replayed.";
    }
    const format = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" });
    const rankings = result.rankings;
    const duration = Date.parse(result.window_end_utc) - Date.parse(result.window_start_utc);
    const shortComparison = duration > 0 && duration <= (7 * 24 + 1) * 3600000;
    const wholesale = result.current_tariff_type === "wholesale";
    const current = rankings.find(row => row.is_current);
    const currentCostLabel = this.currentPlanCostLabel(current, rankings);
    const savingsByPlan = rankings.map(row => this.savingsAgainstCurrent(row, current));
    const highestSavings = Math.max(0, ...savingsByPlan);
    const firstSelection = highestSavings > 0 ? savingsByPlan.indexOf(highestSavings) : 0;
    const scale = Math.max(0.01, ...rankings.map(row => Math.abs(row.net_cost_aud))) * 1.05;
    const heading = document.createElement("div");
    heading.className = "results-head";
    const title = document.createElement("h3");
    title.textContent = "Comparison results";
    const period = document.createElement("span");
    period.id = "replay-period";
    period.textContent = this.formatReplayPeriod(result);
    heading.append(title, period);

    const grid = document.createElement("div");
    grid.className = "results-grid";
    const chart = document.createElement("section");
    chart.className = "chart surface";
    const chartTitle = document.createElement("h4");
    chartTitle.textContent = "Estimated net bill";
    const chartHint = document.createElement("p");
    chartHint.textContent = wholesale
      ? "Wholesale tariffs are not modelled. Estimates are for alternative plans only."
      : "Select a plan to see its summary.";
    const axis = document.createElement("div");
    axis.className = "chart-axis";
    axis.setAttribute("aria-hidden", "true");
    for (const label of ["Cost", "$0", "Credit"]) {
      const caption = document.createElement("span");
      caption.textContent = label;
      axis.append(caption);
    }
    chart.append(chartTitle, chartHint, axis);
    const panel = document.createElement("aside");
    panel.className = "plan-summary surface";
    panel.setAttribute("aria-label", "Selected plan summary");
    panel.setAttribute("aria-live", "polite");
    const select = (row, button) => {
      chart.querySelector('[aria-pressed="true"]')?.setAttribute("aria-pressed", "false");
      button.setAttribute("aria-pressed", "true");
      panel.replaceChildren(...this.planSummary(row, rankings, format, shortComparison, wholesale));
      this.placePlanSummary();
    };

    let previousCost;
    let rank;
    for (const [index, row] of rankings.entries()) {
      const hasHighestSavings = highestSavings > 0 && savingsByPlan[index] === highestSavings;
      if (row.net_cost_aud !== previousCost) rank = row.rank;
      previousCost = row.net_cost_aud;
      const item = document.createElement("button");
      item.type = "button";
      item.className = "result " + this.billType(row.net_cost_aud) + (row.is_current ? " current-plan" : "");
      const badges = [];
      if (row.is_current) {
        badges.push(["Current plan", "current-chip"]);
        if (currentCostLabel) badges.push([currentCostLabel, "savings-chip"]);
      }
      if (hasHighestSavings) badges.push(["Highest estimated savings", "savings-chip"]);
      item.setAttribute("aria-pressed", "false");
      item.setAttribute("aria-label", [
        "Rank " + rank, this.displayPlanName(row.name, rankings), ...badges.map(([label]) => label),
        this.billLabel(row.net_cost_aud, format)
      ].join(" · "));

      const caption = document.createElement("span");
      caption.className = "caption";
      const name = document.createElement("span");
      const planName = document.createElement("strong");
      planName.textContent = this.displayPlanName(row.name, rankings);
      name.append(planName);
      for (const [label, colour] of badges) {
        const badge = document.createElement("span");
        badge.className = "plan-chip " + colour;
        badge.textContent = label;
        name.append(badge);
      }
      const amount = document.createElement("span");
      amount.className = "amount";
      amount.textContent = this.billLabel(row.net_cost_aud, format);
      caption.append(name, amount);
      const track = document.createElement("span");
      track.className = "track";
      track.setAttribute("aria-hidden", "true");
      const bar = document.createElement("span");
      bar.className = "bar";
      const width = Math.abs(row.net_cost_aud) / scale * 50;
      bar.style.width = width + "%";
      bar.style.left = (row.net_cost_aud > 0 ? 50 - width : 50) + "%";
      track.append(bar);
      item.append(caption, track);
      item.addEventListener("click", () => select(row, item));
      chart.append(item);
    }
    grid.append(chart, panel);
    out.append(heading);
    const warnings = result.data_quality?.warnings || [];
    if(warnings.length) {
      const warning = document.createElement("div");
      warning.className = "quality-warning";
      warning.setAttribute("role","status");
      warning.textContent = "Data-quality notice: " + warnings.join(" ");
      out.append(warning);
    }
    out.append(grid);
    this.resultGrid = grid;
    this.planPanel = panel;
    select(rankings[firstSelection], chart.querySelectorAll(".result")[firstSelection]);
  }

  placePlanSummary() {
    if (!this.resultGrid?.isConnected) return;
    const chart = this.resultGrid.querySelector(".chart");
    if (this.shadowRoot.querySelector("ha-card").clientWidth <= 760) {
      const selected = chart.querySelector('[aria-pressed="true"]');
      if (selected && selected.nextElementSibling !== this.planPanel) selected.after(this.planPanel);
    } else if (this.planPanel.parentElement !== this.resultGrid) {
      this.resultGrid.append(this.planPanel);
    }
  }

  billType(value) {
    return value < 0 ? "credit" : value > 0 ? "cost" : "neutral";
  }

  billLabel(value, currency) {
    return currency.format(Math.abs(value)) + (value ? " " + this.billType(value) : "");
  }

  planNameParts(name) {
    const label = String(name ?? "").replace(/\s+-\s+\d{4}-\d{2}-\d{2}$/, "");
    const regional = /^(.*) - (ACT|NSW|NT|QLD|SA|TAS|VIC|WA) - (.+)$/.exec(label);
    return regional ? { name: regional[1], region: regional[2] + " · " + regional[3] } : { name: label };
  }

  currentPlanCostLabel(current, rankings) {
    if (!Number.isFinite(current?.net_cost_aud) || !Number.isFinite(current.intervals_compared) ||
        current.intervals_compared <= 0) return "";
    const alternatives = rankings.filter(row => !row.is_current && Number.isFinite(row.net_cost_aud));
    if (!alternatives.some(row => row.intervals_compared === current.intervals_compared)) return "";
    const cents = Math.round(current.net_cost_aud * 100);
    const lowestAlternative = Math.min(...alternatives.map(row => Math.round(row.net_cost_aud * 100)));
    if (lowestAlternative < cents) return "";
    if (lowestAlternative > cents) return "Lowest estimated cost";
    return alternatives.some(row => row.intervals_compared === current.intervals_compared &&
      Math.round(row.net_cost_aud * 100) === cents) ? "Tied for lowest estimated cost" : "";
  }

  savingsAgainstCurrent(row, current) {
    if (row.is_current || !current || !Number.isFinite(row.intervals_compared) ||
        row.intervals_compared <= 0 || row.intervals_compared !== current.intervals_compared ||
        !Number.isFinite(row.net_cost_aud) || !Number.isFinite(current.net_cost_aud)) return 0;
    return Math.max(0, Math.round((current.net_cost_aud - row.net_cost_aud) * 100) / 100);
  }

  planSummary(row, rankings, currency, shortComparison = false, wholesale = false) {
    const panel = this.planPanel;
    panel.classList.remove("credit", "cost", "neutral");
    panel.classList.add(this.billType(row.net_cost_aud));

    const top = document.createElement("div");
    top.className = "plan-top";
    const heading = document.createElement("h4");
    heading.textContent = "Plan summary";
    const { name, region } = this.planNameParts(row.name);
    const nameLine = document.createElement("p");
    nameLine.className = "plan-name";
    nameLine.textContent = name;
    top.append(heading, nameLine);
    if (region && region !== this.commonPlanRegion(rankings)) {
      const area = document.createElement("p");
      area.className = "plan-region";
      area.textContent = region;
      top.append(area);
    }
    const net = document.createElement("p");
    net.className = "plan-net";
    net.textContent = currency.format(Math.abs(row.net_cost_aud));
    const netNote = document.createElement("p");
    netNote.className = "plan-note";
    netNote.textContent = "Estimated " + (row.net_cost_aud === 0 ? "net bill" : this.billType(row.net_cost_aud)) + " for this period";
    const estimateNotice = document.createElement("p");
    estimateNotice.className = "plan-note";
    estimateNotice.textContent = "Estimates rely on Home Assistant data, which may be incomplete or inaccurate. Use as a guide only; actual costs may differ. Not financial advice.";
    top.append(net, netNote);
    const planLinks = this.planLinks(row);
    if (planLinks.length) {
      const links = document.createElement("div");
      links.className = "plan-links";
      for (const destination of planLinks) {
        const link = document.createElement("a");
        link.href = destination.url;
        link.textContent = destination.label + " ↗";
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        links.append(link);
      }
      top.append(links);
    }
    if (row.report?.solar_scenario) {
      const scenario = row.report.solar_scenario;
      const number = new Intl.NumberFormat("en-AU", {maximumFractionDigits:2});
      const solarNote = document.createElement("p");
      solarNote.className = "plan-note";
      solarNote.textContent = "Simulated solar array · " + number.format(scenario.existing_kw) + " → " +
        number.format(scenario.simulated_kw) + " kW";
      top.append(solarNote);
    }
    if (row.is_current && Number.isFinite(row.recorded_net_cost_aud)) {
      const benchmark = document.createElement("p");
      benchmark.className = "plan-note";
      benchmark.textContent = (row.report?.solar_scenario ? "Recorded grid flows (existing system) · " : "Based on recorded grid flows · ") +
        this.billLabel(row.recorded_net_cost_aud, currency);
      top.append(benchmark);
    }
    top.append(estimateNotice);
    if (shortComparison && this.hasEndingSoc(row) && row.report) {
      const socNote = document.createElement("p");
      socNote.className = "plan-note";
      socNote.textContent = "Short-period costs can differ because plans may finish with different battery levels. See the ending battery SOC in Energy flows and tariff rules.";
      top.append(socNote);
    }

    const bottom = document.createElement("div");
    bottom.className = "plan-bottom";
    const compare = document.createElement("p");
    compare.className = "plan-compare";
    const note = document.createElement("p");
    note.className = "plan-note";
    const comparable = rankings.filter(plan => plan !== row && Number.isFinite(row.intervals_compared) &&
      row.intervals_compared > 0 && plan.intervals_compared === row.intervals_compared);
    if (row.is_current) {
      const next = comparable[0];
      if (next) {
        const gap = Math.round((next.net_cost_aud - row.net_cost_aud) * 100) / 100;
        compare.textContent = gap > 0 ? "Your current plan ranks first" :
          gap < 0 ? "Your current plan costs more" : "Your current plan ties for lowest cost";
        if (gap) note.textContent = currency.format(Math.abs(gap)) +
          (gap > 0 ? " lower than the next best plan, " : " higher than ") + this.displayPlanName(next.name, rankings) + ".";
      }
    } else {
      const current = comparable.find(plan => plan.is_current);
      if (current) {
        const savings = this.savingsAgainstCurrent(row, current);
        if (savings > 0) {
          const callout = document.createElement("div");
          callout.className = "savings-callout";
          const label = document.createElement("span");
          label.className = "savings-label";
          label.textContent = "Potential savings";
          const amount = document.createElement("strong");
          amount.textContent = currency.format(savings);
          const context = document.createElement("span");
          context.className = "savings-context";
          context.textContent = "Lower than your current plan for this period.";
          callout.append(label, amount, context);
          bottom.append(callout);
        } else {
          const difference = Math.round((row.net_cost_aud - current.net_cost_aud) * 100) / 100;
          compare.textContent = difference > 0 ? currency.format(difference) + " higher than your current plan" :
            "Same estimate as your current plan";
        }
      } else if (!wholesale) {
        note.textContent = rankings.some(plan => plan.is_current) ?
          "The current plan was compared over a different number of readings." : "Your current tariff is unavailable for comparison.";
      }
    }
    if (compare.textContent) bottom.append(compare);
    if (note.textContent) bottom.append(note);
    const totals = document.createElement("dl");
    totals.className = "plan-totals";
    for (const [label, value] of [
      ["Ranking", rankings.filter(plan => plan.net_cost_aud < row.net_cost_aud).length + 1 + " of " + rankings.length],
      ["Grid import cost", Number.isFinite(row.report?.import_cost_aud) ? currency.format(row.report.import_cost_aud) : ""],
      ["Feed-in credit", Number.isFinite(row.report?.export_credit_aud) ? currency.format(row.report.export_credit_aud) : ""],
      ["Supply charges", Number.isFinite(row.report?.supply_charge_aud) ? currency.format(row.report.supply_charge_aud) : ""]
    ]) {
      if (!value) continue;
      const line = document.createElement("div");
      const key = document.createElement("dt");
      const amount = document.createElement("dd");
      key.textContent = label;
      amount.textContent = value;
      line.append(key, amount);
      totals.append(line);
    }
    bottom.append(totals);
    if (row.report) bottom.append(this.planReport(row, currency, shortComparison));
    return [top, bottom];
  }

  renderUnavailable(plans) {
    const callout = this.shadowRoot.querySelector("#unavailable");
    callout.replaceChildren();
    if (!plans.length) return;
    const heading = document.createElement("strong");
    heading.textContent = "Tariffs unavailable for comparison";
    callout.append(heading);
    const groups = new Map();
    for (const plan of plans) {
      const name = this.plans?.find(option => option.file === plan.plan_id)?.label || plan.plan_id;
      const reason = plan.message || "This tariff could not be simulated.";
      if (!groups.has(reason)) groups.set(reason, []);
      groups.get(reason).push(this.displayPlanName(name));
    }
    for (const [reason, names] of groups) {
      const explanation = document.createElement("p");
      explanation.textContent = reason;
      const list = document.createElement("ul");
      for (const name of names) {
        const item = document.createElement("li");
        item.textContent = name;
        list.append(item);
      }
      callout.append(explanation, list);
    }
  }

  hasEndingSoc(row) {
    return Number.isFinite(row.ending_soc_pct) && row.ending_soc_pct >= 0 && row.ending_soc_pct <= 100;
  }

  planReport(row, currency, shortComparison = false) {
    const report = row.report;
    const number = new Intl.NumberFormat("en-AU", { maximumFractionDigits: 2 });
    const kwh = value => Number.isFinite(value) ? number.format(value) + " kWh" : null;
    const rate = value => number.format(value * 100) + " c/kWh";
    const time = band => band.start === band.end ? "All day" : band.start.slice(0, 5) + "–" + band.end.slice(0, 5);
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = "Energy flows and tariff rules";
    const totals = document.createElement("ul");
    const show = (list, text) => {
      const item = document.createElement("li");
      item.textContent = text;
      list.append(item);
    };
    for (const [label, value] of [
      ["Grid imports", kwh(row.import_kwh)], ["Grid exports", kwh(row.export_kwh)],
      ["Solar generation", kwh(report.solar_kwh)], ["EV charging", kwh(report.ev_kwh)],
      ["Import cost", Number.isFinite(report.import_cost_aud) ? currency.format(report.import_cost_aud) : null],
      ["Feed-in credit", Number.isFinite(report.export_credit_aud) ? currency.format(report.export_credit_aud) : null],
      ["Supply charge", Number.isFinite(report.supply_charge_aud) ? currency.format(report.supply_charge_aud) : null],
      ["Net cost", currency.format(row.net_cost_aud)]
    ]) if (value != null) show(totals, label + " · " + value);
    if (report.solar_scenario) {
      show(totals, "Recorded solar generation (existing system) · " + kwh(report.solar_scenario.recorded_solar_kwh));
    }
    if (shortComparison && this.hasEndingSoc(row)) {
      const soc = new Intl.NumberFormat("en-AU", { maximumFractionDigits: 1 }).format(row.ending_soc_pct);
      show(totals, "Battery SOC at end of period · " + soc + "%");
    }
    const assumptions = document.createElement("ul");
    if (report.ev?.window) {
      show(assumptions, "EV charging · " + report.ev.window + " local · " + number.format(report.ev.limit_kw) + " kW charger limit");
      show(assumptions, "EV energy sources · " + kwh(report.ev.grid_kwh) + " grid · " + kwh(report.ev.solar_kwh) + " solar");
    } else if (report.ev?.mode === "none") {
      show(assumptions, "Excluded recorded EV charging · " + kwh(report.ev.recorded_kwh));
    }
    show(assumptions, "Supply charge · " + currency.format(report.daily_supply_charge_aud) + " per day");
    if (typeof report.policy?.dynamic_charging === "boolean") {
      show(assumptions, "Dynamic charging · " + (report.policy.dynamic_charging ? "On" : "Off"));
    }
    show(assumptions, "Grid charging to peak · " + (report.policy?.grid_charge_to_peak
      ? number.format(report.policy?.peak_target_soc_pct) + "% battery target" : "Off"));
    if (report.policy?.export_reserve_strategy) {
      const labels = {configured_reserves:"My export cut-off settings",maximum_safety:"Dynamic reserve · Maximum safety",
        balanced:"Dynamic reserve · Balanced",maximum_export:"Dynamic reserve · Maximum export"};
      show(assumptions, "Battery export · " + (report.policy.export_objective ?
        (labels[report.policy.export_reserve_strategy] ?? "Configured export reserves") : "Off"));
    }
    show(assumptions, number.format(row.intervals_compared) + " five-minute intervals compared · " +
      number.format(report.estimated_intervals) + " estimated");
    const tz = row.forecast_coverage?.tariff_timezone;
    if (tz) show(assumptions, "Tariff clock · " + tz.replaceAll("_", " "));
    for (const band of (report.import_bands ?? [])) show(assumptions, "Import · " + time(band) + " · " + rate(band.rate));
    if (report.free_import) {
      const cap = report.free_import.allowance_kwh;
      show(assumptions, "Free import · " + time(report.free_import) +
        (cap === null ? "" : " · Up to " + kwh(cap) + " per day"));
    }
    for (const band of (report.export_bands ?? [])) {
      const cap = band.mode === "fixed" ? " · " + kwh(band.allowance_kwh) + " scheduled battery export limit" :
        band.mode === "tiered" ? " · " + kwh(band.allowance_kwh) +
          (band.reset === "local_day" ? " per day" : " per day averaged over the billing period") +
          ", then " + rate(band.excess_rate) : "";
      const batteryRule = band.battery_export_enabled === false ? " · Battery export off" :
        band.battery_export_enabled === true ? " · " +
          (band.configured_export_reserve_pct != null ? number.format(band.configured_export_reserve_pct) + "% export SOC reserve" :
            "Dynamic reserve") : "";
      show(assumptions, "Export · " + time(band) + " · " + rate(band.rate) + cap + batteryRule);
    }
    details.append(summary, totals, assumptions);
    return details;
  }

  tariffDateFormat(options) {
    const zones = [this.coverage?.timezone, this._hass?.states?.["input_text.timezone"]?.state,
      this._hass?.config?.time_zone, "UTC"];
    for (const timeZone of zones) {
      if (!timeZone) continue;
      try {
        return new Intl.DateTimeFormat("en-AU", { ...options, timeZone });
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
      }
    }
  }

  formatReplayPeriod(result) {
    const start = Date.parse(result.window_start_utc);
    const end = Date.parse(result.window_end_utc);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return "";
    const dateFormat = this.tariffDateFormat({ dateStyle: "medium", timeStyle: "short" });
    const zoneLabel = dateFormat.resolvedOptions().timeZone.replaceAll("_", " ");
    const hours = (end - start) / 3600000;
    const duration = hours % 24 === 0
      ? new Intl.NumberFormat("en-AU", { style: "unit", unit: "day", unitDisplay: "long" }).format(hours / 24)
      : new Intl.NumberFormat("en-AU", { style: "unit", unit: "hour", unitDisplay: "long" }).format(hours);
    return (result.period_label ? result.period_label + " · " : "") +
      duration + " · " + dateFormat.format(start) + " to " + dateFormat.format(end) +
      " (" + zoneLabel + ")";
  }
}
customElements.define("em-tariff-simulator", EnergyManagerTariffSimulator);

