const cardType = "em-solar-performance-card";
const defaultEntity = "sensor.em_solar_performance";
const dayMs = 86400000;
const windowDays = 30;
const reasons = {
  curtailed: "EM curtailment",
  downtime: "Inverter downtime",
  meter_gap: "PV meter or recording gap",
  meter_reset: "PV meter reset",
  forecast_missing: "Morning forecast missing",
  forecast_zero: "Morning forecast was zero",
  daylight_unknown: "Daylight status unavailable",
  curtailment_unknown: "Curtailment status unavailable",
  downtime_unknown: "Inverter status unavailable",
};

function energy(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function durationLabel(minutes) {
  if (minutes === null) return "—";
  const total = Math.round(minutes);
  const hours = Math.floor(total / 60);
  const remaining = total % 60;
  return [hours ? `${hours}h` : "", remaining || !hours ? `${remaining}m` : ""].filter(Boolean).join(" ");
}

function lastCompletedDays(now, timeZone) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    year: "numeric", month: "2-digit", day: "2-digit", timeZone,
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  const midnight = Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day));
  return Array.from({ length: windowDays }, (_, index) =>
    new Date(midnight - (windowDays - index) * dayMs).toISOString().slice(0, 10));
}

function compare(dates, records) {
  const byDate = new Map((Array.isArray(records) ? records : []).filter(Boolean)
    .map(record => [record.date, record]));
  const days = dates.map(date => {
    const record = byDate.get(date);
    const forecast = energy(record?.forecast_kwh);
    const actual = energy(record?.actual_kwh);
    const flags = Array.isArray(record?.flags) ? record.flags : [];
    const comparable = forecast > 0 && actual !== null && flags.length === 0;
    const exportLimitMinutes = energy(record?.export_limit_minutes);
    const exportLimitChecked = record?.export_limit_checked === true;
    const solarLimitMinutes = energy(record?.solar_limit_minutes);
    const solarLimitChecked = record?.solar_limit_checked === true;
    const potentiallyLimited = solarLimitMinutes > 0;
    const curtailed = flags.includes("curtailed");
    const estimatedMinutes = energy(record?.curtailment_estimated_minutes);
    const curtailmentMinutes = energy(record?.curtailment_minutes);
    const estimateChecked = record?.curtailment_estimate_checked === true;
    const curtailedKwh = curtailed && estimatedMinutes > 0 ? energy(record?.curtailed_kwh) : null;
    const exportEstimatedMinutes = energy(record?.export_estimated_minutes);
    const exportEstimateChecked = record?.export_estimate_checked === true;
    const legacyExportEstimate = record?.export_legacy_estimate === true ||
      (solarLimitMinutes === null && exportEstimatedMinutes > 0);
    const exportCurtailedKwh = exportEstimatedMinutes > 0 ? energy(record?.export_curtailed_kwh) : null;
    const potential = actual !== null && (curtailedKwh !== null || exportCurtailedKwh !== null)
      ? actual + (curtailedKwh ?? 0) + (exportCurtailedKwh ?? 0) : null;
    const explanation = [];
    if (!record) explanation.push("No daily record");
    else {
      for (const flag of flags) explanation.push(reasons[flag] ?? "Quality flag");
      if (forecast === null && !flags.includes("forecast_missing")) explanation.push("Forecast unavailable");
      if (forecast === 0 && !flags.includes("forecast_zero")) explanation.push("Morning forecast was zero");
      if (actual === null && !flags.includes("meter_gap") && !flags.includes("meter_reset")) explanation.push("Measured PV unavailable");
    }
    return { date, forecast, actual, comparable, explanation, downtimeChecked: record?.downtime_checked === true,
      exportLimitMinutes, exportLimitChecked, solarLimitMinutes, solarLimitChecked, legacyExportEstimate, potentiallyLimited, curtailed, curtailedKwh,
      curtailmentMinutes, estimatedMinutes, estimateChecked, potential,
      exportEstimatedMinutes, exportEstimateChecked, exportCurtailedKwh,
      curtailmentOnly: curtailed && flags.length === 1 && forecast > 0 && actual !== null };
  });
  const comparable = days.filter(day => day.comparable);
  const forecastTotal = comparable.reduce((total, day) => total + day.forecast, 0);
  const actualTotal = comparable.reduce((total, day) => total + day.actual, 0);
  const limited = comparable.filter(day => day.potentiallyLimited);
  const curtailedDays = days.filter(day => day.curtailed);
  const estimatedDays = curtailedDays.filter(day => day.curtailedKwh !== null);
  const exportEstimatedDays = days.filter(day => day.exportCurtailedKwh !== null);
  const exportEstimatedTotal = exportEstimatedDays.reduce((sum, day) => sum + day.exportCurtailedKwh, 0);
  return { days, count: comparable.length,
    bias: forecastTotal > 0 ? (actualTotal - forecastTotal) / forecastTotal : null,
    downtimeChecked: comparable.every(day => day.downtimeChecked),
    exportLimitedDays: limited.length,
    exportLimitMinutes: limited.reduce((total, day) => total + day.solarLimitMinutes, 0),
    exportLimitChecked: comparable.every(day => day.solarLimitChecked),
    legacyExportDays: exportEstimatedDays.filter(day => day.legacyExportEstimate).length,
    exportEstimatedTotal, exportEstimatedDays: exportEstimatedDays.length,
    curtailedDays: curtailedDays.length, estimatedDays: estimatedDays.length,
    estimatedTotal: estimatedDays.reduce((total, day) => total + day.curtailedKwh, 0),
  };
}

class EmSolarPerformanceCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this.shadowRoot.innerHTML = `
      <style>
        :host { display: block; min-width: 0; max-width: 100%; }
        ha-card {
          --forecast-color: var(--primary-color, #3389c5);
          --actual-color: var(--energy-solar-color, #d88f18);
          --export-curtail-color: #a855d5;
          --limit-color: var(--warning-color, #e5a32c);
          --muted: var(--secondary-text-color, #646970);
          color: var(--primary-text-color, #202329);
          padding: 16px;
          box-sizing: border-box; min-width: 0; max-width: 100%;
          container-type: inline-size;
        }
        [hidden] { display: none !important; }
        h2, p { margin: 0; }
        header { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; }
        h2 { font-size: 16px; font-weight: 600; }
        ha-icon { --mdc-icon-size: 20px; color: var(--actual-color); }
        #summary { font-size: 15px; font-weight: 600; margin-bottom: 4px; }
        #status, #coverage, #quality, #export-quality, #performance-note, #curtail-summary,
        #scale, #range, .legend, summary, th, td { color: var(--muted); font-size: 12px; line-height: 1.4; }
        #quality, #export-quality, #performance-note, #curtail-summary { margin-top: 5px; }
        #export-warning { margin-top: 10px; padding: 8px 10px; border-left: 3px solid var(--limit-color);
          background: rgba(245, 158, 11, .08); font-size: 12px; line-height: 1.5; }
        #export-warning strong { display: block; color: var(--limit-color); margin-bottom: 3px; }
        .legend { display: flex; gap: 8px 14px; flex-wrap: wrap; margin-top: 14px; }
        .legend span { display: inline-flex; align-items: center; gap: 5px; }
        .legend i { flex: 0 0 8px; width: 8px; height: 8px; border-radius: 2px; background: var(--swatch); }
        .forecast { --swatch: var(--forecast-color); }
        .actual { --swatch: var(--actual-color); }
        .legend .excluded { --swatch: var(--muted); }
        .legend .limited { --swatch: var(--limit-color); }
        .curtailed-fill, .legend .curtailed i { background: repeating-linear-gradient(135deg,
          var(--actual-color) 0 1px, transparent 1px 4px); border: 1px solid var(--actual-color); box-sizing: border-box; }
        .export-curtailed-fill, .legend .export-curtailed i { background: repeating-linear-gradient(135deg,
          var(--export-curtail-color) 0 1px, transparent 1px 4px); border: 1px solid var(--export-curtail-color); box-sizing: border-box; }
        #export-curtail-summary { color: var(--muted); font-size: 12px; line-height: 1.4; margin-top: 5px; }
        .axis { display: flex; justify-content: space-between; gap: 6px; margin: 5px 0 0; }
        #chart { display: grid; grid-template-columns: repeat(30, minmax(0, 1fr)); gap: 2px;
          height: 76px; align-items: stretch; border-bottom: 1px solid var(--divider-color, #8886); }
        .day { display: flex; align-items: flex-end; gap: 1px; position: relative; }
        .day.excluded:not(.curtailment-only) .bar, .day.excluded:not(.curtailment-only) .stack { opacity: .4; }
        .day.excluded::after, .day.limited::after { content: ""; position: absolute; bottom: -4px;
          width: 100%; height: 2px; background: var(--muted); }
        .day.limited:not(.excluded)::after { background: var(--limit-color); }
        .day.empty::after { opacity: .35; }
        .bar { flex: 1; min-width: 0; background: var(--swatch); border-radius: 1px 1px 0 0; }
        .stack { flex: 1; min-width: 0; display: flex; flex-direction: column-reverse; }
        .stack > div { flex: none; width: 100%; box-sizing: border-box; }
        .stack .actual { background: var(--actual-color); }
        details { margin-top: 12px; }
        summary { cursor: pointer; }
        .table-wrap { margin-top: 6px; min-width: 0; max-width: 100%; }
        table { width: 100%; border-collapse: collapse; }
        th, td { text-align: left; padding: 4px 5px; vertical-align: top;
          min-width: 0; overflow-wrap: anywhere; }
        th[scope="row"] { font-weight: 600; color: var(--primary-text-color); }
        .limited-detail { color: var(--limit-color); }
        .metric-label { display: none; }
        /* Compact by default: also works in browsers without container queries. */
        table, tbody { display: block; }
        thead { position: absolute; width: 1px; height: 1px; padding: 0;
          margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
        tbody tr { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: 4px 10px; padding: 6px 0; border-bottom: 1px solid var(--divider-color, #8886); }
        tbody tr:last-child { border-bottom: 0; }
        tbody th, tbody td { padding: 0; }
        .daily-date { order: 0; }
        .daily-comparison { order: 1; text-align: right; font-size: 11px; }
        .daily-forecast { order: 2; }
        .daily-actual { order: 3; }
        .daily-potential { order: 4; }
        .daily-em { order: 5; }
        .daily-export { order: 6; }
        .daily-duration { order: 7; }
        .compact-hidden { display: none; }
        .metric-label { display: block; font-size: 11px; color: var(--muted); font-weight: 500; }
        .metric-value { display: block; font-variant-numeric: tabular-nums; }
        .daily-comparison .metric-label { display: none; }
        @container (min-width: 400px) {
          tbody tr { grid-template-columns: repeat(3, minmax(0, 1fr)); }
          .daily-comparison { grid-column: 2 / -1; }
        }
        @container (min-width: 780px) {
          table { display: table; table-layout: fixed; }
          thead { display: table-header-group; position: static; width: auto; height: auto;
            margin: 0; overflow: visible; clip-path: none; white-space: normal; }
          tbody { display: table-row-group; }
          tbody tr { display: table-row; padding: 0; }
          tbody th, tbody td, tbody td.compact-hidden { display: table-cell; padding: 6px 5px; }
          .metric-label { display: none; }
          .daily-comparison { text-align: left; font-size: 12px; }
          thead th:first-child { width: 9%; }
          thead th:last-child { width: 19%; }
        }
      </style>
      <ha-card>
        <header><ha-icon icon="mdi:solar-power-variant" aria-hidden="true"></ha-icon><h2 id="title"></h2></header>
        <p id="status" role="status"></p>
        <section id="result" hidden aria-labelledby="title">
          <p id="summary"></p><p id="coverage"></p><p id="quality" hidden></p>
          <div id="export-warning" hidden><strong>Potential export-limited generation</strong><p id="export-warning-text"></p></div>
          <p id="export-quality" hidden></p><p id="curtail-summary" hidden></p><p id="export-curtail-summary" hidden></p>
          <div class="legend" aria-hidden="true">
            <span class="forecast"><i></i>Solcast</span><span class="actual"><i></i>Measured PV</span>
            <span class="curtailed" id="curtail-legend" hidden><i></i>Estimated EM curtailment</span>
            <span class="export-curtailed" id="export-curtail-legend" hidden><i></i>Estimated export-limit curtailment</span>
            <span class="limited" id="limited-legend" hidden><i></i>Potential export limitation</span>
            <span class="excluded"><i></i>Excluded day</span>
          </div>
          <div class="axis" aria-hidden="true"><span id="scale"></span></div>
          <div id="chart" aria-hidden="true"></div><div class="axis" id="range" aria-hidden="true"></div>
          <p id="performance-note">Measured solar production may be affected by export limits, inverter clipping, curtailment and battery charging constraints.</p>
          <details><summary>Daily values and exclusions</summary><div class="table-wrap">
            <table role="table" aria-label="Daily solar production in kWh"><thead role="rowgroup"><tr role="row">
              <th scope="col" role="columnheader">Day</th><th scope="col" role="columnheader">Forecast</th><th scope="col" role="columnheader">Actual</th>
              <th scope="col" role="columnheader">EM curtailed (est.)</th><th scope="col" role="columnheader">Export-limit curtailed (est.)</th><th scope="col" role="columnheader">Potential (est.)</th>
              <th scope="col" role="columnheader">Solar near limit</th><th scope="col" role="columnheader">Comparison</th>
            </tr></thead><tbody id="table" role="rowgroup"></tbody></table>
          </div></details>
        </section>
      </ha-card>`;
  }
  static getStubConfig() { return { entity: defaultEntity }; }
  setConfig(config = {}) {
    this._config = { entity: config.entity ?? defaultEntity, name: config.name ?? config.title ?? "Solar Performance" };
    this._render();
  }
  set hass(hass) {
    const previous = this._hass;
    this._hass = hass;
    if (!this._config) return;
    const { entity } = this._config;
    if (!previous || previous.states?.[entity] !== hass?.states?.[entity] ||
        previous.language !== hass?.language || previous.config?.time_zone !== hass?.config?.time_zone) this._render();
  }
  getCardSize() { return 3; }
  getGridOptions() { return { columns: 12, min_columns: 6 }; }
  _render() {
    if (!this._config) return;
    const get = id => this.shadowRoot.getElementById(id);
    const set = (id, value) => { get(id).textContent = value; };
    const { entity, name } = this._config;
    const state = this._hass?.states?.[entity];
    const records = state?.attributes?.comparison?.days;
    set("title", name);
    const available = state && !["unknown", "unavailable"].includes(state.state);
    const hasRecords = available && Array.isArray(records) && records.length > 0;
    get("status").hidden = hasRecords;
    get("result").hidden = !hasRecords;
    if (!hasRecords) {
      set("status", available ? "The first daily comparison appears after midnight." : "Waiting for the Solar Performance sensor.");
      return;
    }
    const timeZone = this._hass.config?.time_zone;
    const locale = this._hass.language || undefined;
    const { days, count, bias, downtimeChecked, exportLimitedDays, exportLimitMinutes,
      exportLimitChecked, curtailedDays, estimatedDays, estimatedTotal, exportEstimatedDays, exportEstimatedTotal, legacyExportDays } = compare(lastCompletedDays(Date.now(), timeZone), records);
    const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 });
    const kwh = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
    const dateFormat = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", timeZone: "UTC" });
    const dateLabel = date => dateFormat.format(new Date(date + "T00:00:00Z"));
    const valueLabel = value => value === null ? "—" : kwh.format(value) + " kWh";
    if (bias === null) set("summary", "No comparable days yet");
    else if (Math.abs(bias) < 0.0005) set("summary", "Measured solar was in line with the forecast");
    else set("summary", "Measured solar was " + percent.format(Math.abs(bias)) + (bias < 0 ? " below" : " above") + " forecast in total");
    set("coverage", count + " of the last 30 completed days included");
    get("quality").hidden = !count || downtimeChecked;
    set("quality", "Inverter downtime wasn’t monitored on all included days.");
    get("export-warning").hidden = exportLimitedDays === 0;
    get("limited-legend").hidden = exportLimitedDays === 0;
    set("export-warning-text", "Solar export was near its configured limit without detected battery discharge on " + exportLimitedDays + " of " + count +
      " included days, for approximately " + durationLabel(exportLimitMinutes) + " in total. Solar production may have been restricted, and the difference may not reflect forecast accuracy.");
    get("export-quality").hidden = !count || exportLimitChecked;
    set("export-quality", "Discharge-filtered export limitation wasn’t monitored for all included days.");
    get("curtail-summary").hidden = curtailedDays === 0;
    get("curtail-legend").hidden = !days.some(day => day.potential !== null && day.curtailedKwh > 0);
    set("curtail-summary", (estimatedDays ? "Estimated EM curtailment: " + valueLabel(estimatedTotal) + " across " + estimatedDays + " of " + curtailedDays + " curtailed days. " :
      "EM curtailment detected on " + curtailedDays + " days; energy estimate unavailable. ") +
      "Estimates use Solcast and measured PV, may be partial, and are excluded from the forecast comparison.");
    get("export-curtail-summary").hidden = exportEstimatedDays === 0;
    get("export-curtail-legend").hidden = !days.some(day => day.potential !== null && day.exportCurtailedKwh > 0);
    set("export-curtail-summary", "Estimated export-limit curtailment: " + valueLabel(exportEstimatedTotal) +
      " across " + exportEstimatedDays + " monitored days. Based on Solcast shortfalls near the export ceiling; may include forecast error. Not a correction to the headline comparison." +
      (legacyExportDays ? " Earlier estimates on " + legacyExportDays + " day(s) may include battery discharge." : ""));
    const max = Math.max(1, ...days.flatMap(day => [day.forecast ?? 0, day.potential ?? day.actual ?? 0]));
    const step = 10 ** Math.floor(Math.log10(max));
    const upper = Math.ceil(max / step) * step;
    set("scale", kwh.format(upper) + " kWh");
    set("range", dateLabel(days[0].date) + " – " + dateLabel(days.at(-1).date));
    const chartDays = [], tableRows = [];
    for (const day of days) {
      const group = document.createElement("div");
      group.className = "day" + (day.comparable ? "" : " excluded") +
        (day.forecast === null && day.actual === null ? " empty" : "") + (day.potentiallyLimited ? " limited" : "") +
        (day.curtailmentOnly ? " curtailment-only" : "");
      let detail = day.comparable ? "Included" : day.explanation.join(", ");
      if (day.potentiallyLimited) detail += " · Potential solar export limitation";
      if (day.legacyExportEstimate) detail += " · Earlier estimate may include battery discharge";
      const exportDuration = day.solarLimitMinutes > 0 ? durationLabel(day.solarLimitMinutes) +
        (day.solarLimitChecked ? "" : " (partial)") : "—";
      const rawExportDuration = day.exportLimitMinutes > 0 ? durationLabel(day.exportLimitMinutes) +
        (day.exportLimitChecked ? "" : " (partial)") : "—";
      const curtailedLabel = day.curtailedKwh !== null ? valueLabel(day.curtailedKwh) + (day.estimateChecked ? " (est.)" : " (partial est.)") :
        day.curtailed ? "Unknown" : day.estimateChecked ? valueLabel(0) : "—";
      const exportCurtailedLabel = day.exportCurtailedKwh !== null ? valueLabel(day.exportCurtailedKwh) +
        (day.exportEstimateChecked ? " (est.)" : " (partial est.)") : day.potentiallyLimited ? "Unknown" : day.exportEstimateChecked ? "Not detected" : "—";
      const forecastBar = document.createElement("div");
      forecastBar.className = "bar forecast";
      forecastBar.style.height = (day.forecast ?? 0) / upper * 100 + "%";
      group.append(forecastBar);
      const stack = document.createElement("div");
      stack.className = "stack";
      const total = day.potential ?? day.actual ?? 0;
      stack.style.height = total / upper * 100 + "%";
      const actualBar = document.createElement("div");
      actualBar.className = "actual";
      actualBar.style.height = (total > 0 ? (day.actual ?? 0) / total * 100 : 0) + "%";
      stack.append(actualBar);
      if (day.potential !== null && day.curtailedKwh > 0) {
        const curtailedBar = document.createElement("div");
        curtailedBar.className = "curtailed-fill";
        curtailedBar.style.height = day.curtailedKwh / total * 100 + "%";
        stack.append(curtailedBar);
      }
      if (day.potential !== null && day.exportCurtailedKwh > 0) {
        const bar = document.createElement("div");
        bar.className = "export-curtailed-fill";
        bar.style.height = day.exportCurtailedKwh / total * 100 + "%";
        stack.append(bar);
      }
      group.append(stack);
      group.title = dateLabel(day.date) + " · Forecast " + valueLabel(day.forecast) + " · Actual " + valueLabel(day.actual) +
        " · EM curtailed: " + curtailedLabel + " · Export-limit curtailed: " + exportCurtailedLabel + " · Potential (est., may be partial): " + valueLabel(day.potential) +
        " · Qualifying solar export: " + exportDuration + " · Raw time near export limit: " + rawExportDuration + " · " + detail;
      chartDays.push(group);
      const row = document.createElement("tr");
      row.setAttribute("role", "row");
      const dayHeader = document.createElement("th");
      dayHeader.scope = "row";
      dayHeader.setAttribute("role", "rowheader");
      dayHeader.className = "daily-date";
      dayHeader.textContent = dateLabel(day.date);
      row.append(dayHeader);
      const metrics = [
        ["Forecast", valueLabel(day.forecast), "daily-forecast"],
        ["Measured PV", valueLabel(day.actual), "daily-actual"],
        ["EM curtailed (est.)", curtailedLabel, "daily-em"],
        ["Export-limit curtailed (est.)", exportCurtailedLabel, "daily-export"],
        ["Potential (est.)", valueLabel(day.potential), "daily-potential"],
        ["Solar near limit", exportDuration, "daily-duration"],
        ["Comparison", detail, "daily-comparison"],
      ];
      if (day.forecast === null && day.actual === null) row.classList.add("no-energy");
      const visibleExtras = {
        "daily-em": day.curtailedKwh > 0 || day.curtailed,
        "daily-export": day.exportCurtailedKwh > 0 || (day.potentiallyLimited && day.exportCurtailedKwh === null),
        "daily-potential": day.potential !== null && (day.curtailedKwh > 0 || day.exportCurtailedKwh > 0),
        "daily-duration": day.solarLimitMinutes > 0,
      };
      for (const [label, value, className] of metrics) {
        const cell = document.createElement("td");
        cell.setAttribute("role", "cell");
        cell.className = className;
        if (visibleExtras[className] === false ||
            (day.forecast === null && day.actual === null && ["daily-forecast", "daily-actual"].includes(className))) {
          cell.classList.add("compact-hidden");
        }
        const metricLabel = document.createElement("span");
        metricLabel.className = "metric-label";
        metricLabel.setAttribute("aria-hidden", "true");
        metricLabel.textContent = label;
        const metricValue = document.createElement("span");
        metricValue.className = "metric-value";
        metricValue.textContent = value;
        if (value.includes(" (partial est.)")) {
          metricValue.textContent = value.replace(" (partial est.)", "");
          const qualifier = document.createElement("span");
          qualifier.className = "metric-value";
          qualifier.textContent = "(partial est.)";
          cell.append(metricLabel, metricValue, qualifier);
        } else {
          cell.append(metricLabel, metricValue);
        }
        if ((className === "daily-duration" || className === "daily-comparison") && day.potentiallyLimited) {
          cell.classList.add("limited-detail");
        }
        row.append(cell);
      }
      tableRows.unshift(row);
    }
    get("chart").replaceChildren(...chartDays);
    get("table").replaceChildren(...tableRows);
  }
}
if (!customElements.get(cardType)) {
  customElements.define(cardType, EmSolarPerformanceCard);
  window.customCards = window.customCards || [];
  window.customCards.push({ type: cardType, name: "Solar Performance",
    description: "Compare the morning Solcast forecast with measured PV over 30 days." });
}
