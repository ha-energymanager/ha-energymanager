class EnergyManagerTariffSimulator extends HTMLElement {
  setConfig(config) {
    this.config = config;
    this.attachShadow({ mode: "open" });
    this.shadowRoot.innerHTML = `
      <style>
        ha-card { padding: 20px; }
        form { display: grid; gap: 16px; }
        .fields { display: grid; grid-template-columns: repeat(auto-fit,minmax(155px,1fr)); gap:12px; }
        label { display: grid; gap: 5px; }
        input,select,button { font: inherit; color: var(--primary-text-color); background: var(--card-background-color); }
        input,select,button,details { padding: 8px; border: 1px solid var(--divider-color); border-radius: 6px; }
        button { justify-self: start; cursor: pointer; }
        button:disabled { opacity: .6; cursor: not-allowed; }
        .track { position:relative; height: 14px; background:var(--secondary-background-color); border-radius:4px; }
        .track::after { content:""; position:absolute; left:50%; height:100%; border-left:1px solid var(--secondary-text-color); z-index:1; }
        .bar { position:absolute; height:100%; border-radius:4px; background:var(--secondary-text-color); }
        .cost .bar { background:var(--error-color, #d64545); }
        .credit .bar { background:var(--success-color, #24864f); }
        .current .bar { background:var(--info-color, #1879c4); }
        .chart-axis { display:grid; grid-template-columns: 1fr auto 1fr; gap:12px;
          color:var(--secondary-text-color); font-size:.85em; }
        .chart-axis span:last-child { text-align:right; }
        .comparison-summary { margin:0 0 14px; padding:12px 16px;
          border-inline-start:3px solid var(--info-color, #1879c4);
          background:var(--secondary-background-color); border-radius:6px; }
        .result { display:grid; gap:5px; margin-top:14px; }
        .caption { display:flex; gap:12px; justify-content:space-between; }
        .picker { padding: 10px; border: 1px solid var(--divider-color); border-radius: 6px; display:grid; gap:8px; }
        #alternatives { max-height: 180px; overflow-y: auto; }
        #alternatives label { padding: 4px 0; }
        #alternatives label[hidden] { display: none; }
        #account-status:empty, #job-callout:not(:has(#job-status:not(:empty), #cancel-comparison:not([hidden]))) { display:none; }
        #job-callout { position:sticky; top:0; z-index:3; padding:14px 16px;
          display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:10px;
          background:var(--secondary-background-color, var(--card-background-color));
          border:1px solid var(--info-color, #1879c4); border-inline-start-width:5px;
          border-radius:8px; font-weight:700; font-size:1.05rem; }
        #job-status { flex:1 1 200px; }
        #cancel-comparison { margin-inline-start:auto; }
        #replay-period:empty, #status:empty, #unavailable:empty, #results:empty { display:none; }
        #replay-period { color: var(--secondary-text-color); }
        #unavailable { padding: 12px 16px; border: 1px solid var(--divider-color);
          border-inline-start: 3px solid var(--warning-color, #e9a23b); border-radius: 6px; }
        #unavailable p { margin: 8px 0 0; }
        #unavailable ul { margin: 4px 0 0; padding-inline-start: 20px; }
      </style>
      <ha-card>
        <form>
          <div id="job-callout">
            <div id="job-status" role="status" aria-live="polite"></div>
            <button id="cancel-comparison" type="button" hidden>Cancel comparison</button>
          </div>
          <div id="account-status" role="status">Verifying simulator account…</div>
          <div class="fields">
            <label>Current tariff<select name="current" required></select></label>
            <label>Export strategy<select name="objective">
              <option value="optimise_battery">Optimise battery</option><option value="maximise_profit">Maximise profit</option>
            </select></label>
          </div>
          <section class="picker">
            <label for="tariff-search">Alternative tariffs</label>
            <input id="tariff-search" type="search" placeholder="Search by provider or plan">
            <div id="tariff-selection"></div>
            <div id="alternatives"></div>
            <div id="tariff-no-matches" hidden>No matching tariffs.</div>
          </section>
          <label>Comparison period
            <select name="period">
              <option value="">Last 24 hours</option>
              <option value="last_30_days">Last 30 days</option>
              <option value="last_full_month" data-premium>Last full month</option>
              <option value="last_6_months" data-premium>Last 6 months</option>
              <option value="last_year" data-premium>Last year</option>
              <option value="season" data-premium>Completed season</option>
            </select>
          </label>
          <small id="season-note" hidden>Completed seasons will be available from 1 June 2027.</small>
          <div id="season-settings" hidden>
            <label>Season<select name="season" disabled>
              <option value="summer">Summer</option><option value="autumn">Autumn</option>
              <option value="winter">Winter</option><option value="spring">Spring</option>
            </select></label>
            <label>Starting year<select name="season_year" disabled></select></label>
          </div>
          <div class="fields" id="settings"></div>
          <button type="submit" disabled>Run comparison</button>
          <div id="selection-hint" aria-live="polite">Loading tariff catalogue…</div>
          <div id="status" role="status" aria-live="polite"></div>
          <div id="replay-period"></div>
          <aside id="unavailable" aria-label="Tariffs unavailable for comparison"></aside>
          <div id="results"></div>
        </form>
      </ha-card>`;
    this.form = this.shadowRoot.querySelector("form");
    this.selectionHint = this.shadowRoot.querySelector("#selection-hint");
    this.status = this.shadowRoot.querySelector("#status");
    this.jobStatus = this.shadowRoot.querySelector("#job-status");
    this.cancelButton = this.shadowRoot.querySelector("#cancel-comparison");
    this.cancelButton.addEventListener("click", () => this.cancelComparison());
    this.accountStatus = this.shadowRoot.querySelector("#account-status");
    const period = this.form.elements.period;
    this.premiumOptions = [...period.querySelectorAll("[data-premium]")];
    for (const option of this.premiumOptions) option.disabled = true;
    period.addEventListener("change", () => this.updateSeasonChoices());
    this.form.elements.season.addEventListener("change", () => this.updateSeasonChoices());
    this.fields = [
      ["capacity_kwh", "Battery capacity (kWh)", "", "any", "input_number.battery_capacity"],
      ["charge_limit_w", "Charge limit (W)", "", 1, "input_number.inverter_max_charge_power"],
      ["discharge_limit_w", "Discharge limit (W)", "", 1, "input_number.inverter_max_discharge_power"],
      ["export_limit_w", "Export limit (W)", "", 1, "input_number.inverter_export_power_hardlimit"],
      ["min_soc_pct", "Minimum SOC (%)", "", "any"],
      ["max_soc_pct", "Maximum SOC (%)", 100, 1, "input_number.inverter_max_soc"],
      ["target_soc_pct", "Peak target SOC (%)", 100, 1],
      ["grid_import_limit_w", "Grid import limit (W)", 14490, 1]
    ];
    this.editedFields = new Set();
    const settings = this.shadowRoot.querySelector("#settings");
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
    const chargingChanged = () => {
      const enabled = this.form.elements.charging.checked;
      for (const name of ["target_soc_pct", "grid_import_limit_w"]) {
        this.form.elements[name].disabled = !enabled;
      }
    };
    this.form.elements.charging.addEventListener("change", chargingChanged);
    chargingChanged();
    this.shadowRoot.querySelector("#tariff-search").addEventListener("input", () => this.filterChoices());
    this.form.elements.current.addEventListener("change", () => this.updateChoices());
    this.form.addEventListener("submit", event => this.run(event));
  }

  set hass(hass) {
    this._hass = hass;
    if (!this.form || !hass?.states) return;
    const state = entity => hass.states[entity]?.state;
    const numberState = entity => {
      const value = state(entity);
      return typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
    };
    const socFloors = [
      numberState("input_number.inverter_min_soc"),
      numberState("input_number.inverter_reserved_soc_backup")
    ].filter(value => Number.isFinite(value) && value >= 0 && value <= 100);
    const defaults = {
      min_soc_pct: socFloors.length ? Math.max(...socFloors) : NaN,
      target_soc_pct: Number(this.config.battery?.max_soc_pct ?? state("input_number.inverter_max_soc"))
    };
    for (const [name, , , , entity] of this.fields) {
      if (this.editedFields.has(name)) continue;
      const value = this.config.battery?.[name] ?? (entity ? numberState(entity) : defaults[name]);
      if (Number.isFinite(value)) this.form.elements[name].value = value;
    }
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
    this.checkAccount(hass);
    const distributor = (state("input_select.electricity_distributor") || "").trim();
    if (!this.catalogue && !this.catalogueLoading && !this.catalogueFailed) this.loadCatalogue();
    const currentTariff = state("input_select.other_tariff_plan");
    if (this.catalogue && (distributor !== this.distributor || currentTariff !== this.currentTariff)) {
      this.filterPlans(distributor);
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

  setAccount(account) {
    if (this.account === account) return;
    this.account = account;
    const premium = account === "premium";
    const period = this.form.elements.period;
    if (!premium && period.selectedOptions[0]?.hasAttribute("data-premium")) {
      period.value = "last_30_days";
    }
    for (const option of this.premiumOptions) option.disabled = !premium;
    this.updateSeasonChoices();
    this.updateChoices();
  }

  checkAccount(hass) {
    const tier = hass.states["input_boolean.em_api_server"]?.state;
    if (tier === "on" || tier === "off") {
      clearTimeout(this.accountTimer);
      this.accountRequest = null;
      this.setAccount(tier === "on" ? "premium" : "free");
      this.accountStatus.textContent = "";
      return;
    }
    const sensor = hass.states["sensor.em_tariff_simulator_account"];
    const attrs = sensor?.attributes;
    if (this.accountRequest && attrs?.request_id === this.accountRequest) {
      clearTimeout(this.accountTimer);
      if (sensor.state === "ok" && ["free", "premium"].includes(attrs.account)) {
        this.setAccount(attrs.account);
        this.accountStatus.textContent = "";
      } else {
        this.accountStatus.textContent = attrs.message || "Could not verify the simulator account.";
      }
      return;
    }
    if (this.accountRequest) return;
    this.setAccount(null);
    this.accountStatus.textContent = "Verifying simulator account…";
    this.accountRequest = crypto.randomUUID?.() ?? String(Date.now());
    const requestId = this.accountRequest;
    this.accountTimer = setTimeout(() => {
      if (this.accountRequest === requestId && !this.account) this.accountStatus.textContent = "No account response. Check the simulator flow and reload.";
    }, 15000);
    hass.callApi("POST", "events/em_tariff_simulator_request", {
      operation: "account", request_id: this.accountRequest
    }).catch(() => {
      if (this.accountRequest !== requestId) return;
      clearTimeout(this.accountTimer);
      this.accountStatus.textContent = "Could not request simulator account details.";
    });
  }

  completedSeasonYears(season, now = Date.now()) {
    const startMonths = { summer: 11, autumn: 2, winter: 5, spring: 8 };
    const clock = this.tariffDateFormat({ year: "numeric", month: "2-digit", day: "2-digit" });
    const today = Object.fromEntries(clock.formatToParts(now).map(part => [part.type, Number(part.value)]));
    const localDate = Date.UTC(today.year, today.month - 1, today.day);
    const years = [];
    for (let year = today.year; year >= 2027; year--) {
      if (Date.UTC(year, startMonths[season] + 3, 1) <= localDate) years.push(year);
    }
    return years;
  }

  updateSeasonChoices() {
    const { period, season, season_year: year } = this.form.elements;
    const available = [...season.options].some(option => this.completedSeasonYears(option.value).length);
    const option = period.querySelector('option[value="season"]');
    option.disabled = this.account !== "premium" || !available;
    this.shadowRoot.querySelector("#season-note").hidden = this.account !== "premium" || available;
    if (option.disabled && period.value === "season") period.value = "";
    const seasonal = period.value === "season";
    this.shadowRoot.querySelector("#season-settings").hidden = !seasonal;
    season.disabled = !seasonal;
    year.disabled = !seasonal;
    if (!seasonal) return;
    for (const choice of season.options) choice.disabled = !this.completedSeasonYears(choice.value).length;
    if (season.selectedOptions[0]?.disabled) season.value = [...season.options].find(choice => !choice.disabled).value;
    const current = year.value;
    const years = this.completedSeasonYears(season.value).map(String);
    year.replaceChildren(...years.map(value => new Option(value, value)));
    year.value = years.includes(current) ? current : years[0];
  }

  async loadCatalogue() {
    this.catalogueLoading = true;
    try {
      const ref = await fetch("https://api.github.com/repos/ha-energymanager/energy-manager-tariffs/git/ref/heads/main",
        { cache: "no-cache" });
      if (!ref.ok) throw new Error("Could not check the latest tariff catalogue.");
      const { object } = await ref.json();
      if (!/^[a-f0-9]{40}$/i.test(object?.sha || "")) throw new Error("Invalid tariff catalogue revision.");
      const response = await fetch("https://raw.githubusercontent.com/ha-energymanager/energy-manager-tariffs/" +
        object.sha + "/tariffs/index.json");
      if (!response.ok) throw new Error("Could not load the tariff catalogue.");
      const index = await response.json();
      if (index.format !== "energy_manager_tariff_index" || !Array.isArray(index.plans)) {
        throw new Error("Invalid tariff catalogue.");
      }
      this.catalogueCommit = object.sha;
      this.catalogue = index.plans;
      this.filterPlans((this._hass.states["input_select.electricity_distributor"]?.state || "").trim());
    } catch (error) {
      this.catalogueFailed = true;
      this.selectionHint.textContent = "";
      this.status.textContent = error.message;
    } finally {
      this.catalogueLoading = false;
    }
  }

  displayPlanName(name) {
    return String(name).replace(/\s+-\s+\d{4}-\d{2}-\d{2}$/, "");
  }

  filterPlans(distributor) {
    this.distributor = distributor;
    const matching = this.catalogue.filter(plan => String(plan.dnsp).toLowerCase() === distributor.toLowerCase() &&
      /^[A-Za-z0-9][A-Za-z0-9_-]{0,199}\.json$/.test(plan.file));
    const currentLabel = this._hass.states["input_select.other_tariff_plan"]?.state;
    this.currentTariff = currentLabel;
    const current = matching.find(plan => plan.label === currentLabel);
    const states = [...new Set(matching.map(plan => plan.state).filter(Boolean))];
    const state = current?.state ?? (states.length === 1 ? states[0] : null);
    this.plans = state ? matching.filter(plan => plan.state === state)
      .sort((a, b) => a.label.localeCompare(b.label)) : [];
    this.form.elements.current.replaceChildren(new Option("Select current tariff", ""),
      ...this.plans.map(plan => new Option(this.displayPlanName(plan.label), plan.file)));
    this.form.elements.current.value = current?.file || "";
    this.updateChoices();
    if (!this.plans.length) {
      this.selectionHint.textContent = states.length > 1
        ? "Select your current plan in Other tariff settings to identify your state."
        : "No plans match your Home Assistant electricity distributor.";
    }
  }

  updateChoices() {
    const container = this.shadowRoot.querySelector("#alternatives");
    const selected = new Set([...container.querySelectorAll("input:checked")].map(input => input.value));
    container.replaceChildren();
    const maximum = this.account === "premium" ? 4 : 1;
    const refresh = () => {
      const checked = container.querySelectorAll("input:checked").length;
      for (const input of container.querySelectorAll("input")) input.disabled = !input.checked && checked >= maximum;
      this.shadowRoot.querySelector("#tariff-selection").textContent =
        checked + "/" + maximum + " selected";
      const current = this.form.elements.current.value;
      this.form.querySelector('button[type="submit"]').disabled = this.busy || !checked || !current || !this.account;
      this.selectionHint.textContent = this.busy || !this.plans?.length ? "" :
        !current ? "Select your current tariff." :
          !checked ? "Choose at least one plan under Alternative tariffs." : "";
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
      label.dataset.search = input.dataset.label.toLowerCase();
      input.addEventListener("change", refresh);
      text.append(input, " " + input.dataset.label);
      label.append(text);
      container.append(label);
    }
    refresh();
    this.filterChoices();
  }

  filterChoices() {
    const search = this.shadowRoot.querySelector("#tariff-search").value.trim().toLowerCase();
    const options = [...this.shadowRoot.querySelectorAll("#alternatives label")];
    for (const option of options) option.hidden = !option.dataset.search.includes(search);
    this.shadowRoot.querySelector("#tariff-no-matches").hidden = !search || options.some(option => !option.hidden);
  }

  async run(event) {
    event.preventDefault();
    const planIds = [...this.shadowRoot.querySelectorAll("#alternatives input:checked")].map(input => input.value);
    if (this.busy || !this.account || !this.catalogueCommit || !planIds.length || !this.form.reportValidity()) return;
    const values = new FormData(this.form);
    const currentPlan = values.get("current");
    if (!currentPlan) {
      this.showResult({status: "error", message: "Select your current tariff."});
      return;
    }
    const battery = Object.fromEntries(this.fields.slice(0, 6).map(([name]) => [name, Number(values.get(name))]));
    this.jobId = null;
    const randomBytes = crypto.getRandomValues(new Uint8Array(16));
    const hex = Array.from(randomBytes, byte => byte.toString(16).padStart(2, "0")).join("");
    // Home Assistant templates can coerce a digit-only string to an
    // integer. Keep the prefix until Node-RED builds the queue API body.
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
          scheduled_export: true, export_objective: values.get("objective"), battery,
          ...(values.get("period") ? { period: values.get("period") } : {}),
          ...(values.get("period") === "season" ? {
            season: values.get("season"), season_year: Number(values.get("season_year"))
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
        this.showResult({status: "submit_unknown", message: error.message || "Submission could not be confirmed."});
      }
    }
  }

  async cancelComparison() {
    if (!this.requestId || this.cancelling || this.jobPhase === "running") return;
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
    if (!result || typeof result !== "object") return;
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
    this.shadowRoot.querySelector("#replay-period").textContent = this.formatReplayPeriod(result);
    if (result.intervals_present === 0 && result.intervals_expected > 0) {
      this.status.textContent = "No data found for the selected date range.";
      return;
    }
    if (unavailable.length && !result.rankings?.length) {
      this.status.textContent = "Choose at least two supported tariffs to compare.";
      return;
    }
    if (!result.rankings?.length) {
      this.status.textContent = result.message || "No comparable tariffs were returned.";
      return;
    }
    if (result.status === "partial") {
      this.status.textContent = result.rankings.length === 1
        ? "Only one tariff returned a result. There is no ranking to compare."
        : "Partial result. Some tariffs could not be replayed.";
    }
    const format = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" });
    const scale = Math.max(.01, ...result.rankings.map(row => Math.abs(row.net_cost_aud)));
    const message = result.rankings.length > 1 ? this.comparisonMessage(result.rankings, format) : "";
    if (message) {
      const summary = document.createElement("p");
      summary.className = "comparison-summary";
      summary.textContent = message;
      out.append(summary);
    }
    const axis = document.createElement("div");
    axis.className = "chart-axis";
    for (const label of ["Cost", "$0", "Credit"]) {
      const caption = document.createElement("span");
      caption.textContent = label;
      axis.append(caption);
    }
    out.append(axis);
    let previousCost;
    let rank;
    for (const row of result.rankings) {
      if (row.net_cost_aud !== previousCost) rank = row.rank;
      previousCost = row.net_cost_aud;
      const item = document.createElement("div");
      item.className = "result " + (row.net_cost_aud < 0 ? "credit" : "cost") +
        (row.is_current ? " current" : "");
      const caption = document.createElement("div");
      caption.className = "caption";
      const title = document.createElement("strong");
      title.textContent = rank + ". " + this.displayPlanName(row.name) + (row.is_current ? " · Current" : "");
      const amount = document.createElement("span");
      amount.textContent = format.format(Math.abs(row.net_cost_aud)) + (row.net_cost_aud < 0 ? " credit" : row.net_cost_aud > 0 ? " cost" : "");
      caption.append(title, amount);
      const track = document.createElement("div");
      track.className = "track";
      track.setAttribute("aria-hidden", "true");
      const bar = document.createElement("div");
      bar.className = "bar";
      const width = Math.abs(row.net_cost_aud) / scale * 50;
      bar.style.width = width + "%";
      bar.style.left = (row.net_cost_aud > 0 ? 50 - width : 50) + "%";
      track.append(bar);
      item.append(caption, track);
      out.append(item);
    }
    this.status.textContent = "";
  }

  comparisonMessage(rankings, format) {
    const current = rankings.find(row => row.is_current);
    if (!current) return "Your current tariff is unavailable for comparison.";
    const alternatives = rankings.filter(row => !row.is_current &&
      row.intervals_compared === current.intervals_compared);
    if (!alternatives.length) return "";
    const best = alternatives.reduce((lowest, row) =>
      row.net_cost_aud < lowest.net_cost_aud ? row : lowest);
    const savings = Math.round((current.net_cost_aud - best.net_cost_aud) * 100) / 100;
    if (savings > 0) {
      return this.displayPlanName(best.name) + " may be more cost effective than your current tariff. " +
        "Estimated saving for this period: " + format.format(savings) + ".";
    }
    if (savings === 0) return "Your current tariff is tied for best among the plans compared.";
    return "Your current tariff appears to be the best of the plans compared for this period.";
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

  tariffDateFormat(options) {
    const zones = [this._hass?.states?.["input_text.timezone"]?.state,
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
