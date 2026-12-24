const API_BASE = "/api/v1";

// Keep Chart.js instances outside Alpine's reactive Proxy wrapper
let mcChartInstance = null;
let detChartInstance = null;
let stratChartInstance = null;

function defaultSpendingPhases() {
  return {
    enabled: false,
    go_go: {
      enabled: true,
      start_age: 63,
      end_age: 74,
      spending_multiplier: 1.15,
      real_annual_drift: 0.0,
      healthcare_buffer_annual: 0,
    },
    slow_go: {
      enabled: true,
      start_age: 75,
      end_age: 84,
      spending_multiplier: 0.9,
      real_annual_drift: -0.01,
      healthcare_buffer_annual: 4000,
    },
    no_go: {
      enabled: true,
      start_age: 85,
      end_age: 120,
      spending_multiplier: 0.75,
      real_annual_drift: 0.0,
      healthcare_buffer_annual: 25000,
    },
  };
}

function normalizeScenario(loaded) {
  if (!loaded.parameters) loaded.parameters = {};
  if (!loaded.parameters.spending_phases) {
    loaded.parameters.spending_phases = defaultSpendingPhases();
  }
  if (Array.isArray(loaded.accounts)) {
    loaded.accounts.forEach((a) => {
      if (
        a.contribution_growth_rate === undefined ||
        a.contribution_growth_rate === null
      ) {
        a.contribution_growth_rate = 0.0;
      }
    });
  } else {
    loaded.accounts = [];
  }
  if (!Array.isArray(loaded.income_streams)) {
    loaded.income_streams = [];
  } else {
    loaded.income_streams.forEach((s) => {
      if (
        s.type === "pension" &&
        (s.survivor_benefit_pct === undefined || s.survivor_benefit_pct === null)
      ) {
        s.survivor_benefit_pct = 0.5;
      }
    });
  }
  if (!loaded.tax_config) loaded.tax_config = {};
  if (loaded.tax_config.switch_to_single_on_spouse_death === undefined) {
    loaded.tax_config.switch_to_single_on_spouse_death = true;
  }
  if (loaded.tax_config.widows_penalty_enabled === undefined) {
    loaded.tax_config.widows_penalty_enabled = false;
  }
  if (
    loaded.tax_config.spouse_death_age === undefined ||
    loaded.tax_config.spouse_death_age === null ||
    loaded.tax_config.spouse_death_age === ""
  ) {
    loaded.tax_config.spouse_death_age = 80;
  }
  if (
    loaded.tax_config.survivor_expense_multiplier === undefined ||
    loaded.tax_config.survivor_expense_multiplier === null
  ) {
    loaded.tax_config.survivor_expense_multiplier = 0.8;
  }
  return loaded;
}

function retirementApp() {
  return {
    activeTab: "montecarlo",
    loading: false,
    optimizing: false,
    errorMessage: null,
    scenario: {
      schema_version: "1.1",
      scenario_name: "Loading...",
      parameters: {
        current_age: 50,
        retirement_age: 63,
        end_age: 95,
        base_calendar_year: 2026,
        annual_living_expenses: 85000,
        inflation_rate: 0.025,
        default_return_rate: 0.07,
        spending_phases: defaultSpendingPhases(),
      },
      accounts: [],
      income_streams: [],
      tax_config: {
        filing_status: "married_filing_jointly",
        birth_year: 1976,
        switch_to_single_on_spouse_death: true,
        widows_penalty_enabled: false,
        spouse_death_age: 80,
        survivor_expense_multiplier: 0.8,
        ss_taxation_mode: "current_law",
        taxable_account_gain_ratio: 0.5,
        state_schedules: [],
        tax_schedules: [],
      },
      strategy_options: {},
    },
    mcSettings: {
      num_trials: 1000,
      inflation_volatility: 0.012,
      random_seed: null,
    },
    detResult: null,
    mcResult: null,
    optObjective: "preserve_principal",
    optIncomeConfidence: 0.9,
    optMinSpending: 30000,
    optMaxSpending: 400000,
    optScalePhaseOverrides: true,
    maxIncomeResult: null,
    heirTaxRate: 0.24,
    rothResult: null,

    // Tax Strategies Evaluator State
    stratLoading: false,
    stratHeirTaxRate: 0.24,
    stratConvEndAge: "",
    stratQcdAmount: 10000,
    stratIncludeSsDelay: true,
    stratCategoryFilter: "all",
    stratSortBy: "heir_wealth",
    stratChartMode: "tax_breakdown",
    stratAppliedNotice: false,
    stratIncludedIds: [
      "baseline",
      "deferred_first",
      "pro_rata",
      "std_deduction_fill",
      "roth_12",
      "roth_22",
      "roth_24",
      "irmaa_cap",
      "qcd_offset",
      "ss_delay_70_roth",
    ],
    taxStrategiesResult: null,
    selectedStrategyId: null,

    // AI Prompt Modal State
    aiModalOpen: false,
    aiFocus: "general_audit",
    aiAnonymize: true,
    aiCustomQuestion: "",
    aiPromptText: "",
    aiTokens: 0,
    copied: false,

    async init() {
      await this.loadTemplate();
    },

    async loadTemplate() {
      this.errorMessage = null;
      try {
        const res = await fetch(`${API_BASE}/scenarios/template`);
        if (!res.ok) throw new Error(`Template HTTP ${res.status}`);
        const loaded = await res.json();
        this.scenario = normalizeScenario(loaded);
        await this.runAllSimulations();
      } catch (err) {
        console.error(err);
        this.errorMessage = "Could not connect to the simulation API.";
      }
    },

    getMcPayloadSettings() {
      const rawSeed = this.mcSettings.random_seed;
      const seed =
        rawSeed === "" || rawSeed === null || rawSeed === undefined
          ? null
          : Number(rawSeed);
      return {
        num_trials: Number(this.mcSettings.num_trials) || 1000,
        inflation_volatility: Number(this.mcSettings.inflation_volatility) || 0,
        random_seed: Number.isFinite(seed) ? seed : null,
      };
    },

    async runAllSimulations() {
      if (this.loading) return;
      this.loading = true;
      this.errorMessage = null;
      try {
        const [detRes, mcRes] = await Promise.all([
          fetch(`${API_BASE}/simulate/deterministic`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(this.scenario),
          }),
          fetch(`${API_BASE}/simulate/montecarlo`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              simulation: this.scenario,
              mc_settings: this.getMcPayloadSettings(),
            }),
          }),
        ]);

        if (!detRes.ok) {
          const errText = await detRes.text();
          throw new Error(`Deterministic API error (${detRes.status}): ${errText}`);
        }
        if (!mcRes.ok) {
          const errText = await mcRes.text();
          throw new Error(`Monte Carlo API error (${mcRes.status}): ${errText}`);
        }

        const detData = await detRes.json();
        const mcData = await mcRes.json();

        this.detResult = detData;
        this.mcResult = mcData;

        this.$nextTick(() => {
          requestAnimationFrame(() => this.renderCharts());
        });
      } catch (err) {
        console.error("Simulation error:", err);
        this.errorMessage = err.message || "Failed to run simulation.";
      } finally {
        this.loading = false;
      }
    },

    async runMaxIncomeOpt() {
      this.optimizing = true;
      this.errorMessage = null;
      try {
        const res = await fetch(`${API_BASE}/optimize/max-income`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            simulation: this.scenario,
            mc_settings: this.getMcPayloadSettings(),
            objective: this.optObjective,
            target_confidence: this.optIncomeConfidence,
            min_annual_spending: this.optMinSpending,
            max_annual_spending: this.optMaxSpending,
            scale_phase_overrides: this.optScalePhaseOverrides,
          }),
        });
        if (!res.ok) {
          const errText = await res.text();
          throw new Error(`Max Income API error (${res.status}): ${errText}`);
        }
        this.maxIncomeResult = await res.json();
      } catch (err) {
        console.error(err);
        this.errorMessage = err.message || "Failed to run max-income optimizer.";
      } finally {
        this.optimizing = false;
      }
    },

    applyOptimalSpending() {
      if (!this.maxIncomeResult) return;
      const oldSpend = this.scenario.parameters.annual_living_expenses;
      const newSpend = Math.round(this.maxIncomeResult.optimal_annual_spending);
      this.scenario.parameters.annual_living_expenses = newSpend;
      if (
        this.optScalePhaseOverrides &&
        oldSpend > 0 &&
        this.scenario.parameters.spending_phases?.enabled
      ) {
        const scale = newSpend / oldSpend;
        const sp = this.scenario.parameters.spending_phases;
        ["go_go", "slow_go", "no_go"].forEach((key) => {
          if (sp[key] && sp[key].annual_budget_override != null) {
            sp[key].annual_budget_override = Math.round(
              sp[key].annual_budget_override * scale
            );
          }
        });
      }
      this.runAllSimulations();
    },

    async runRothOpt() {
      this.optimizing = true;
      this.errorMessage = null;
      try {
        const res = await fetch(`${API_BASE}/optimize/roth-conversions`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            simulation: this.scenario,
            heir_marginal_tax_rate: this.heirTaxRate,
          }),
        });
        if (!res.ok) {
          const errText = await res.text();
          throw new Error(`Roth Optimizer API error (${res.status}): ${errText}`);
        }
        this.rothResult = await res.json();
      } catch (err) {
        console.error(err);
        this.errorMessage = err.message || "Failed to run Roth conversion optimizer.";
      } finally {
        this.optimizing = false;
      }
    },

    availableStrategyOptions() {
      const opts = [
        { id: "baseline", label: "Baseline (Conv.)", category: "baseline" },
        { id: "deferred_first", label: "Tax-Deferred First", category: "withdrawal_order" },
        { id: "pro_rata", label: "Pro-Rata Blended", category: "withdrawal_order" },
        { id: "std_deduction_fill", label: "Std. Deduction (0%)", category: "roth_conversion" },
        { id: "roth_12", label: "Bracket Fill 12%", category: "roth_conversion" },
        { id: "roth_22", label: "Bracket Fill 22%", category: "roth_conversion" },
        { id: "roth_24", label: "Bracket Fill 24%", category: "roth_conversion" },
        { id: "irmaa_cap", label: "IRMAA-Aware Roth", category: "advanced" },
      ];
      if ((Number(this.stratQcdAmount) || 0) > 0) {
        opts.push({ id: "qcd_offset", label: "QCD RMD Offset", category: "advanced" });
      }
      if (this.stratIncludeSsDelay) {
        opts.push({ id: "ss_delay_70_roth", label: "SS Delay 70 + 22%", category: "advanced" });
      }
      return opts;
    },

    isStrategyIncluded(id) {
      return id === "baseline" || this.stratIncludedIds.includes(id);
    },

    toggleIncludedStrategy(id) {
      if (id === "baseline") return;
      if (this.stratIncludedIds.includes(id)) {
        this.stratIncludedIds = this.stratIncludedIds.filter((x) => x !== id);
      } else {
        this.stratIncludedIds = [...this.stratIncludedIds, id];
      }
    },

    syncSsDelaySelection() {
      if (this.stratIncludeSsDelay) {
        if (!this.stratIncludedIds.includes("ss_delay_70_roth")) {
          this.stratIncludedIds = [...this.stratIncludedIds, "ss_delay_70_roth"];
        }
      } else {
        this.stratIncludedIds = this.stratIncludedIds.filter((x) => x !== "ss_delay_70_roth");
      }
    },

    setStrategyPreset(preset) {
      const avail = this.availableStrategyOptions();
      if (preset === "all") {
        this.stratIncludedIds = avail.map((o) => o.id);
      } else {
        this.stratIncludedIds = avail
          .filter((o) => o.id === "baseline" || o.category === preset)
          .map((o) => o.id);
      }
    },

    async openTaxStrategiesTab() {
      this.activeTab = "tax_strategies";
      if (!this.taxStrategiesResult) {
        await this.runTaxStrategies();
      } else {
        this.$nextTick(() => this.renderStrategyChart());
      }
    },

    async runTaxStrategies() {
      this.stratLoading = true;
      this.errorMessage = null;
      try {
        const rawEndAge = this.stratConvEndAge;
        const convEndAge =
          rawEndAge === "" || rawEndAge === null || rawEndAge === undefined
            ? null
            : Number(rawEndAge);
        const included = Array.from(new Set(["baseline", ...this.stratIncludedIds]));
        const res = await fetch(`${API_BASE}/optimize/tax-strategies`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            simulation: this.scenario,
            heir_marginal_tax_rate: Number(this.stratHeirTaxRate) || 0,
            conversion_end_age: Number.isFinite(convEndAge) ? convEndAge : null,
            qcd_annual_amount: Math.max(0, Number(this.stratQcdAmount) || 0),
            include_ss_delay: Boolean(this.stratIncludeSsDelay),
            strategy_ids: included,
          }),
        });
        if (!res.ok) {
          const errText = await res.text();
          throw new Error(`Tax Strategies API error (${res.status}): ${errText}`);
        }
        const data = await res.json();
        this.taxStrategiesResult = data;
        if (
          !this.selectedStrategyId ||
          !data.strategies.some((s) => s.id === this.selectedStrategyId)
        ) {
          this.selectedStrategyId = data.best_heir_wealth_id || data.baseline_id;
        }
        this.$nextTick(() => {
          requestAnimationFrame(() => this.renderStrategyChart());
        });
      } catch (err) {
        console.error(err);
        this.errorMessage = err.message || "Failed to evaluate tax strategies.";
      } finally {
        this.stratLoading = false;
      }
    },

    stratById(id) {
      if (!id || !this.taxStrategiesResult?.strategies) return null;
      return this.taxStrategiesResult.strategies.find((s) => s.id === id) || null;
    },

    selectedStrategy() {
      return this.stratById(this.selectedStrategyId);
    },

    selectStrategy(id) {
      if (!id) return;
      this.selectedStrategyId = id;
      this.$nextTick(() => this.renderStrategyChart());
    },

    filteredStrategies() {
      if (!this.taxStrategiesResult?.strategies) return [];
      const cat = this.stratCategoryFilter;
      let list =
        cat === "all"
          ? [...this.taxStrategiesResult.strategies]
          : this.taxStrategiesResult.strategies.filter(
              (s) => s.category === cat || s.category === "baseline"
            );
      switch (this.stratSortBy) {
        case "combined_tax":
          list.sort((a, b) => a.combined_lifetime_taxes - b.combined_lifetime_taxes);
          break;
        case "owner_tax":
          list.sort((a, b) => a.lifetime_owner_taxes - b.lifetime_owner_taxes);
          break;
        case "peak_rmd":
          list.sort((a, b) => a.peak_annual_rmd - b.peak_annual_rmd);
          break;
        case "heir_wealth":
        default:
          list.sort((a, b) => b.terminal_after_tax_heir_wealth - a.terminal_after_tax_heir_wealth);
          break;
      }
      return list;
    },

    activeStrategyId() {
      return this.scenario.strategy_options?.active_strategy_id || null;
    },

    activeStrategyName() {
      return this.scenario.strategy_options?.active_strategy_name || null;
    },

    isStrategyActive(id) {
      if (!id) return false;
      const activeId = this.activeStrategyId();
      if (!activeId) return id === "baseline";
      return activeId === id;
    },

    applyTaxStrategy(strat) {
      if (!strat) return;
      if (!this.scenario.strategy_options) this.scenario.strategy_options = {};
      if (strat.id === "baseline") {
        this.clearTaxStrategy();
        return;
      }
      const rawEndAge = this.stratConvEndAge;
      const convEndAge =
        rawEndAge === "" || rawEndAge === null || rawEndAge === undefined
          ? null
          : Number(rawEndAge);

      this.selectedStrategyId = strat.id;
      this.scenario.strategy_options = {
        active_strategy_id: strat.id,
        active_strategy_name: strat.name,
        withdrawal_order: strat.withdrawal_order,
        roth_fill_mode: strat.roth_fill_mode,
        roth_conversion_ceiling: strat.roth_conversion_ceiling,
        roth_conversion_end_age: Number.isFinite(convEndAge) ? convEndAge : null,
        qcd_annual_override: strat.id === "qcd_offset" ? strat.qcd_annual_applied : null,
        ss_claim_age_override: strat.ss_claim_age_override,
      };
      this.stratAppliedNotice = true;
      setTimeout(() => (this.stratAppliedNotice = false), 3500);
      this.runAllSimulations();
      this.$nextTick(() => this.renderStrategyChart());
    },

    clearTaxStrategy() {
      this.scenario.strategy_options = {};
      this.stratAppliedNotice = false;
      this.runAllSimulations();
    },

    stratDeltaLabel(val) {
      if (val === null || val === undefined) return "";
      if (Math.abs(val) < 1) return "Baseline";
      const prefix = val > 0 ? "+" : "";
      return `${prefix}${this.formatCurrency(val)} vs baseline`;
    },

    stratDeltaShort(val) {
      if (val === null || val === undefined || Math.abs(val) < 1) return "—";
      const prefix = val > 0 ? "+" : "";
      return `${prefix}${this.formatCurrency(val)}`;
    },

    mixPct(strat, key) {
      if (!strat?.terminal_by_treatment) return 0;
      const b = strat.terminal_by_treatment;
      const total = (b.taxable || 0) + (b.tax_deferred || 0) + (b.tax_free || 0);
      if (total <= 0) return 0;
      return (((b[key] || 0) / total) * 100).toFixed(1);
    },

    endingMixSummary(strat) {
      if (!strat?.terminal_by_treatment) return "";
      return `${this.mixPct(strat, "taxable")}% Taxable · ${this.mixPct(strat, "tax_deferred")}% Deferred · ${this.mixPct(strat, "tax_free")}% Roth`;
    },

    async openAiModal() {
      this.aiModalOpen = true;
      this.copied = false;
      await this.fetchAiPrompt();
    },

    async fetchAiPrompt() {
      this.errorMessage = null;
      try {
        const res = await fetch(`${API_BASE}/export/ai-prompt`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            simulation: this.scenario,
            focus: this.aiFocus,
            anonymize_labels: this.aiAnonymize,
            custom_user_question: this.aiCustomQuestion || null,
          }),
        });
        if (!res.ok) {
          const errText = await res.text();
          throw new Error(`AI Prompt API error (${res.status}): ${errText}`);
        }
        const data = await res.json();
        this.aiPromptText = data.prompt_text;
        this.aiTokens = data.estimated_tokens;
      } catch (err) {
        console.error(err);
        this.errorMessage = err.message || "Failed to generate AI prompt.";
      }
    },

    async copyAiPrompt() {
      await navigator.clipboard.writeText(this.aiPromptText);
      this.copied = true;
      setTimeout(() => (this.copied = false), 2000);
    },

    addAccount() {
      this.scenario.accounts.push({
        id: "acct_" + Date.now(),
        name: "New Account",
        tax_treatment: "tax_deferred",
        balance: 50000,
        annual_contribution: 0,
        contribution_growth_rate: 0.03,
      });
    },

    addSocialSecurity() {
      this.scenario.income_streams.push({
        type: "social_security",
        name: "Spouse Social Security",
        pia_monthly: 2200,
        full_retirement_age: 67.0,
        claim_age: 67,
        cola_adjusted: true,
      });
    },

    addPension() {
      this.scenario.income_streams.push({
        type: "pension",
        name: "Pension Stream",
        monthly_benefit: 1500,
        start_age: 65,
        cola_rate: 0.02,
        survivor_benefit_pct: 0.5,
      });
    },

    addStateSchedule() {
      const last = this.scenario.tax_config.state_schedules.slice(-1)[0];
      const nextYear = last
        ? (last.effective_end_year ? last.effective_end_year + 1 : last.effective_start_year + 10)
        : (this.scenario.parameters.base_calendar_year || 2026);
      this.scenario.tax_config.state_schedules.push({
        state_code: "TX",
        effective_start_year: nextYear,
        effective_end_year: null,
        effective_rate: 0.0,
        exempt_social_security: true,
        annual_retirement_income_deduction: 0,
        deduction_eligible_age: 65,
        cost_of_living_multiplier: 0.92,
      });
    },

    widowsPenaltyActiveLabel() {
      const tc = this.scenario?.tax_config;
      if (
        !tc ||
        !tc.widows_penalty_enabled ||
        tc.filing_status !== "married_filing_jointly" ||
        tc.spouse_death_age === null ||
        tc.spouse_death_age === undefined ||
        tc.spouse_death_age === ""
      ) {
        return null;
      }
      return `Widow's Penalty @ Age ${Number(tc.spouse_death_age)}`;
    },

    peakMarginalBracket() {
      if (!this.detResult?.projections?.length) return "--";
      const peak = Math.max(
        ...this.detResult.projections.map((p) => p.marginal_tax_rate || 0)
      );
      return (peak * 100).toFixed(1) + "%";
    },

    exportJson() {
      const blob = new Blob([JSON.stringify(this.scenario, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const slug = (this.scenario.scenario_name || "scenario")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_");
      a.download = `${slug}.json`;
      a.click();
      URL.revokeObjectURL(url);
    },

    importJson(event) {
      const file = event.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async (e) => {
        try {
          const loaded = JSON.parse(e.target.result);
          this.scenario = normalizeScenario(loaded);
          await this.runAllSimulations();
        } catch (err) {
          this.errorMessage = "Invalid JSON scenario file.";
        }
      };
      reader.readAsText(file);
    },

    formatCurrency(val) {
      if (val === null || val === undefined || Number.isNaN(Number(val))) {
        return "$0";
      }
      return new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: "USD",
        maximumFractionDigits: 0,
      }).format(val);
    },

    renderCharts() {
      const mcCanvas = document.getElementById("mcChart");
      if (
        this.activeTab === "montecarlo" &&
        this.mcResult?.trajectory?.length &&
        mcCanvas
      ) {
        if (mcChartInstance) {
          mcChartInstance.destroy();
          mcChartInstance = null;
        }

        const labels = this.mcResult.trajectory.map((p) => `Age ${p.age}`);
        mcChartInstance = new Chart(mcCanvas.getContext("2d"), {
          type: "line",
          data: {
            labels,
            datasets: [
              {
                label: "P90 (Upside)",
                data: this.mcResult.trajectory.map((p) => p.p90_portfolio),
                borderColor: "rgba(56, 189, 248, 0.6)",
                borderDash: [4, 4],
                pointRadius: 0,
                fill: false,
              },
              {
                label: "P75",
                data: this.mcResult.trajectory.map((p) => p.p75_portfolio),
                borderColor: "rgba(16, 185, 129, 0.35)",
                backgroundColor: "rgba(16, 185, 129, 0.10)",
                pointRadius: 0,
                fill: "+1",
              },
              {
                label: "P50 (Median)",
                data: this.mcResult.trajectory.map((p) => p.p50_portfolio),
                borderColor: "#10b981",
                borderWidth: 2.5,
                pointRadius: 0,
                fill: false,
              },
              {
                label: "P25",
                data: this.mcResult.trajectory.map((p) => p.p25_portfolio),
                borderColor: "rgba(16, 185, 129, 0.35)",
                backgroundColor: "rgba(16, 185, 129, 0.10)",
                pointRadius: 0,
                fill: "-1",
              },
              {
                label: "P10 (Downside)",
                data: this.mcResult.trajectory.map((p) => p.p10_portfolio),
                borderColor: "#f43f5e",
                borderWidth: 1.5,
                borderDash: [4, 4],
                pointRadius: 0,
                fill: false,
              },
            ],
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            interaction: { mode: "index", intersect: false },
            plugins: {
              legend: { labels: { color: "#cbd5e1" } },
            },
            scales: {
              x: { ticks: { color: "#94a3b8" }, grid: { color: "#1e293b" } },
              y: {
                ticks: {
                  color: "#94a3b8",
                  callback: (v) => "$" + (v / 1000000).toFixed(1) + "M",
                },
                grid: { color: "#1e293b" },
              },
            },
          },
        });
      }

      const detCanvas = document.getElementById("detChart");
      if (
        this.activeTab === "deterministic" &&
        this.detResult?.projections?.length &&
        detCanvas
      ) {
        if (detChartInstance) {
          detChartInstance.destroy();
          detChartInstance = null;
        }

        const labels = this.detResult.projections.map((p) => `Age ${p.age}`);
        detChartInstance = new Chart(detCanvas.getContext("2d"), {
          type: "bar",
          data: {
            labels,
            datasets: [
              {
                label: "Taxable",
                data: this.detResult.projections.map(
                  (p) => p.balances_by_treatment.taxable || 0
                ),
                backgroundColor: "#38bdf8",
              },
              {
                label: "Tax-Deferred (401k/IRA)",
                data: this.detResult.projections.map(
                  (p) => p.balances_by_treatment.tax_deferred || 0
                ),
                backgroundColor: "#f59e0b",
              },
              {
                label: "Tax-Free (Roth)",
                data: this.detResult.projections.map(
                  (p) => p.balances_by_treatment.tax_free || 0
                ),
                backgroundColor: "#10b981",
              },
            ],
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            scales: {
              x: {
                stacked: true,
                ticks: { color: "#94a3b8" },
                grid: { color: "#1e293b" },
              },
              y: {
                stacked: true,
                ticks: {
                  color: "#94a3b8",
                  callback: (v) => "$" + (v / 1000000).toFixed(1) + "M",
                },
                grid: { color: "#1e293b" },
              },
            },
            plugins: {
              legend: { labels: { color: "#cbd5e1" } },
            },
          },
        });
      }

      if (this.activeTab === "tax_strategies") {
        this.renderStrategyChart();
      }
    },

    renderStrategyChart() {
      const canvas = document.getElementById("stratCompareChart");
      if (!canvas || !this.taxStrategiesResult?.strategies?.length) return;

      if (stratChartInstance) {
        stratChartInstance.destroy();
        stratChartInstance = null;
      }

      const strategies = this.taxStrategiesResult.strategies;
      const ctx = canvas.getContext("2d");

      const shortLabel = (name) =>
        name
          .replace("Bracket Fill: ", "BF ")
          .replace("Roth Conversions", "Roth")
          .replace("Conventional Order", "Baseline")
          .replace("Fill Std. Deduction (0%)", "Std Ded (0%)")
          .replace("IRMAA-Aware Roth Fill", "IRMAA Cap")
          .replace("Delay SS to 70 + 22% Fill", "SS70 + 22%");

      const fmtMoneyAxis = (v) => {
        if (Math.abs(v) >= 1000000) return "$" + (v / 1000000).toFixed(1) + "M";
        if (Math.abs(v) >= 1000) return "$" + Math.round(v / 1000) + "k";
        return "$" + v;
      };

      const self = this;
      const barBorderColors = strategies.map((s) =>
        s.id === self.selectedStrategyId ? "#e9d5ff" : "transparent"
      );
      const barBorderWidths = strategies.map((s) =>
        s.id === self.selectedStrategyId ? 2.5 : 0
      );
      const handleBarClick = (_evt, elements) => {
        if (elements && elements.length > 0) {
          const idx = elements[0].index;
          if (strategies[idx]) {
            self.selectStrategy(strategies[idx].id);
          }
        }
      };

      if (this.stratChartMode === "tax_breakdown") {
        stratChartInstance = new Chart(ctx, {
          type: "bar",
          data: {
            labels: strategies.map((s) => shortLabel(s.name)),
            datasets: [
              {
                label: "Owner Federal Tax",
                data: strategies.map((s) => s.lifetime_federal_taxes),
                backgroundColor: "#f59e0b",
                borderColor: barBorderColors,
                borderWidth: barBorderWidths,
              },
              {
                label: "Owner State Tax",
                data: strategies.map((s) => s.lifetime_state_taxes),
                backgroundColor: "#38bdf8",
                borderColor: barBorderColors,
                borderWidth: barBorderWidths,
              },
              {
                label: "Est. Heir Tax",
                data: strategies.map((s) => s.estimated_heir_taxes),
                backgroundColor: "#f43f5e",
                borderColor: barBorderColors,
                borderWidth: barBorderWidths,
              },
            ],
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            onClick: handleBarClick,
            scales: {
              x: {
                stacked: true,
                ticks: { color: "#94a3b8", font: { size: 10 } },
                grid: { color: "#1e293b" },
              },
              y: {
                stacked: true,
                ticks: { color: "#94a3b8", callback: fmtMoneyAxis },
                grid: { color: "#1e293b" },
              },
            },
            plugins: {
              legend: { labels: { color: "#cbd5e1" } },
            },
          },
        });
      } else if (this.stratChartMode === "heir_wealth") {
        const bestId = this.taxStrategiesResult.best_heir_wealth_id;
        const baseId = this.taxStrategiesResult.baseline_id;
        stratChartInstance = new Chart(ctx, {
          type: "bar",
          data: {
            labels: strategies.map((s) => shortLabel(s.name)),
            datasets: [
              {
                label: "Net After-Tax Heir Wealth",
                data: strategies.map((s) => s.terminal_after_tax_heir_wealth),
                backgroundColor: strategies.map((s) =>
                  s.id === bestId
                    ? "#10b981"
                    : s.id === baseId
                    ? "#64748b"
                    : "#8b5cf6"
                ),
                borderColor: barBorderColors,
                borderWidth: barBorderWidths,
              },
            ],
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            onClick: handleBarClick,
            scales: {
              x: {
                ticks: { color: "#94a3b8", font: { size: 10 } },
                grid: { color: "#1e293b" },
              },
              y: {
                ticks: { color: "#94a3b8", callback: fmtMoneyAxis },
                grid: { color: "#1e293b" },
              },
            },
            plugins: {
              legend: { labels: { color: "#cbd5e1" } },
            },
          },
        });
      } else {
        const isRmd = this.stratChartMode === "rmd_profile";
        const baseline = this.stratById(this.taxStrategiesResult.baseline_id);
        const best = this.stratById(this.taxStrategiesResult.best_heir_wealth_id);
        const lowestTax = this.stratById(
          isRmd
            ? this.taxStrategiesResult.lowest_peak_rmd_id
            : this.taxStrategiesResult.lowest_owner_tax_id
        );
        const selected = this.selectedStrategy();

        const pickList = [];
        const seen = new Set();
        [
          { s: baseline, color: "#94a3b8", dash: [4, 4] },
          { s: best, color: "#10b981", dash: [] },
          { s: lowestTax, color: "#38bdf8", dash: [] },
          { s: selected, color: "#a78bfa", dash: [] },
        ].forEach(({ s, color, dash }) => {
          if (s && !seen.has(s.id)) {
            seen.add(s.id);
            pickList.push({ s, color, dash });
          }
        });

        const labels = baseline.trajectory.map((pt) => `Age ${pt.age}`);
        stratChartInstance = new Chart(ctx, {
          type: "line",
          data: {
            labels,
            datasets: pickList.map(({ s, color, dash }) => ({
              label: shortLabel(s.name),
              data: s.trajectory.map((pt) =>
                isRmd ? pt.rmd_required : pt.cumulative_tax
              ),
              borderColor: color,
              borderWidth: s.id === this.selectedStrategyId ? 3 : 2,
              borderDash: dash,
              pointRadius: 0,
              fill: false,
            })),
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            interaction: { mode: "index", intersect: false },
            scales: {
              x: { ticks: { color: "#94a3b8" }, grid: { color: "#1e293b" } },
              y: {
                ticks: { color: "#94a3b8", callback: fmtMoneyAxis },
                grid: { color: "#1e293b" },
              },
            },
            plugins: {
              legend: { labels: { color: "#cbd5e1" } },
            },
          },
        });
      }
    },
  };
}