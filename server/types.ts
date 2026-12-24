export type TaxTreatment = 'taxable' | 'tax_deferred' | 'tax_free';
export type FilingStatus = 'single' | 'married_filing_jointly' | 'head_of_household';
export type SsTaxationMode = 'current_law' | 'exempt' | 'flat_85_pct';
export type MaxIncomeObjective = 'preserve_principal' | 'avoid_ruin';
export type AnalysisFocus = 'general_audit' | 'roth_conversion' | 'ss_claiming' | 'legacy_tax';

export interface TaxBracket {
  rate: number;
  up_to: number | null;
}

export interface TaxSchedule {
  regime_id: string;
  name: string;
  base_year: number;
  effective_start_year: number;
  effective_end_year: number | null;
  index_brackets_to_inflation: boolean;
  surtax_multiplier: number;
  standard_deduction: Record<FilingStatus, number>;
  age_65_extra_deduction: Record<FilingStatus, number>;
  ordinary_brackets: Record<FilingStatus, TaxBracket[]>;
  cap_gains_brackets: Record<FilingStatus, TaxBracket[]>;
  niit_rate: number;
  niit_threshold: Record<FilingStatus, number>;
  index_niit_threshold: boolean;
}

export interface RMDRules {
  enabled: boolean;
  birth_year_start_ages: Record<number, number>;
  manual_start_age_override: number | null;
  exempt_roth_accounts: boolean;
  annual_qcd_amount: number;
  qcd_start_age: number;
  custom_divisors: Record<number, number> | null;
}

export interface StateTaxConfig {
  state_code: string;
  effective_start_year: number;
  effective_end_year: number | null;
  effective_rate: number;
  exempt_social_security: boolean;
  annual_retirement_income_deduction: number;
  deduction_eligible_age: number;
  cost_of_living_multiplier: number;
}

export interface TaxConfiguration {
  filing_status: FilingStatus;
  birth_year: number;
  spouse_birth_year: number | null;
  switch_to_single_on_spouse_death: boolean;
  widows_penalty_enabled: boolean;
  spouse_death_age: number | null;
  survivor_expense_multiplier: number;
  ss_taxation_mode: SsTaxationMode;
  taxable_account_gain_ratio: number;
  rmd_rules: RMDRules;
  state_schedules: StateTaxConfig[];
  tax_schedules: TaxSchedule[];
}

export interface PhaseConfig {
  enabled: boolean;
  start_age: number;
  end_age: number;
  annual_budget_override: number | null;
  spending_multiplier: number;
  real_annual_drift: number;
  healthcare_buffer_annual: number;
}

export interface RetirementSpendingPhases {
  enabled: boolean;
  go_go: PhaseConfig;
  slow_go: PhaseConfig;
  no_go: PhaseConfig;
}

export interface Account {
  id: string;
  name: string;
  tax_treatment: TaxTreatment;
  balance: number;
  annual_contribution: number;
  contribution_growth_rate: number;
}

export interface SocialSecurityStream {
  type: 'social_security';
  name: string;
  pia_monthly: number;
  full_retirement_age: number;
  claim_age: number;
  cola_adjusted: boolean;
}

export interface PensionStream {
  type: 'pension';
  name: string;
  monthly_benefit: number;
  start_age: number;
  cola_rate: number;
  survivor_benefit_pct: number;
}

export type IncomeStream = SocialSecurityStream | PensionStream;

export interface SimulationParameters {
  current_age: number;
  retirement_age: number;
  end_age: number;
  base_calendar_year: number;
  annual_living_expenses: number;
  inflation_rate: number;
  default_return_rate: number;
  spending_phases: RetirementSpendingPhases;
}

export interface SimulationRequest {
  schema_version: string;
  scenario_name: string;
  parameters: SimulationParameters;
  accounts: Account[];
  income_streams: IncomeStream[];
  tax_config: TaxConfiguration;
  strategy_options: Record<string, string | number | boolean | null>;
}

export interface YearlyProjection {
  year_index: number;
  calendar_year: number;
  age: number;
  inflation_factor: number;
  living_expenses: number;
  spending_phase: string;
  gross_income: number;
  guaranteed_income: number;
  rmd_required: number;
  qcd_applied: number;
  roth_conversion: number;
  withdrawals: number;
  portfolio_withdrawal_gross: number;
  agi: number;
  taxable_ss: number;
  federal_tax: number;
  state_tax: number;
  state_code: string;
  marginal_tax_rate: number;
  taxes_paid: number;
  shortfall: number;
  total_portfolio: number;
  balances_by_treatment: Record<string, number>;
  filing_status: FilingStatus;
  is_survivor_year: boolean;
}

export interface SimulationResponse {
  scenario_name: string;
  success: boolean;
  terminal_portfolio: number;
  lifetime_taxes: number;
  total_taxes_paid: number;
  shortfall_years: number;
  projections: YearlyProjection[];
}

export interface AssetClassAssumption {
  id: string;
  name: string;
  expected_return: number;
  volatility: number;
}

export interface MonteCarloSettings {
  num_trials: number;
  random_seed: number | null;
  inflation_volatility: number;
  asset_classes: AssetClassAssumption[];
  correlation_matrix: number[][];
  account_allocations: Record<string, Record<string, number>>;
}

export interface MonteCarloRequest {
  simulation: SimulationRequest;
  mc_settings: MonteCarloSettings;
}

export interface PercentileBandPoint {
  year_index: number;
  calendar_year: number;
  age: number;
  p10_portfolio: number;
  p25_portfolio: number;
  p50_portfolio: number;
  p75_portfolio: number;
  p90_portfolio: number;
  p50_taxes_paid: number;
  survival_rate_at_age: number;
}

export interface MonteCarloResponse {
  num_trials: number;
  probability_of_success: number;
  principal_preservation_rate: number;
  median_terminal_portfolio: number;
  p10_terminal_portfolio: number;
  p90_terminal_portfolio: number;
  median_lifetime_taxes: number;
  trajectory: PercentileBandPoint[];
}

export interface MaxIncomeRequest {
  simulation: SimulationRequest;
  mc_settings: MonteCarloSettings;
  objective: MaxIncomeObjective;
  target_confidence: number;
  min_annual_spending: number;
  max_annual_spending: number;
  scale_phase_overrides: boolean;
}

export interface MaxIncomeResponse {
  objective: MaxIncomeObjective;
  optimal_annual_spending: number;
  achieved_confidence: number;
  probability_of_success: number;
  principal_preservation_rate: number;
  median_terminal_portfolio: number;
  iterations_run: number;
}

export interface RothConversionRequest {
  simulation: SimulationRequest;
  heir_marginal_tax_rate: number;
  heir_cap_gains_rate: number;
  candidate_bracket_ceilings: number[];
  conversion_end_age: number | null;
}

export interface RothStrategyEvaluation {
  target_bracket_ceiling: number;
  lifetime_owner_taxes: number;
  estimated_heir_taxes: number;
  combined_lifetime_taxes: number;
  terminal_after_tax_heir_wealth: number;
}

export interface RothConversionResponse {
  recommended_bracket_ceiling: number;
  net_heir_wealth_gain_vs_baseline: number;
  evaluations: RothStrategyEvaluation[];
}

export interface PromptExportRequest {
  simulation: SimulationRequest;
  focus: AnalysisFocus;
  anonymize_labels: boolean;
  custom_user_question: string | null;
}

export interface PromptExportResponse {
  prompt_text: string;
  estimated_tokens: number;
}

export type WithdrawalOrder = 'taxable_first' | 'deferred_first' | 'pro_rata' | 'roth_first';
export type RothFillMode = 'none' | 'bracket' | 'std_deduction' | 'irmaa_cap';

export interface DeterministicStrategyOverrides {
  withdrawal_order?: WithdrawalOrder;
  roth_fill_mode?: RothFillMode;
  roth_conversion_ceiling?: number | null;
  roth_conversion_end_age?: number | null;
  qcd_annual_override?: number | null;
  qcd_start_age_override?: number | null;
  ss_claim_age_override?: number | null;
  conversion_tax_source?: 'outside_first' | 'deferred_first';
}

export interface TaxStrategyYearlyPoint {
  age: number;
  calendar_year: number;
  total_tax: number;
  cumulative_tax: number;
  rmd_required: number;
  roth_conversion: number;
  marginal_tax_rate: number;
  agi: number;
  total_portfolio: number;
  balances_by_treatment: Record<string, number>;
}

export interface TaxStrategyResult {
  id: string;
  name: string;
  category: 'baseline' | 'withdrawal_order' | 'roth_conversion' | 'advanced';
  short_tag: string;
  description: string;
  best_for: string;
  trade_offs: string;
  withdrawal_order: WithdrawalOrder;
  roth_fill_mode: RothFillMode;
  roth_conversion_ceiling: number | null;
  qcd_annual_applied: number;
  ss_claim_age_override: number | null;
  success: boolean;
  shortfall_years: number;
  lifetime_federal_taxes: number;
  lifetime_state_taxes: number;
  lifetime_owner_taxes: number;
  estimated_heir_taxes: number;
  combined_lifetime_taxes: number;
  terminal_portfolio: number;
  terminal_after_tax_heir_wealth: number;
  net_heir_wealth_delta_vs_baseline: number;
  combined_tax_delta_vs_baseline: number;
  peak_annual_rmd: number;
  peak_marginal_bracket: number;
  avg_effective_tax_rate: number;
  total_roth_converted: number;
  total_qcd_donated: number;
  irmaa_hit_years: number;
  terminal_by_treatment: Record<string, number>;
  trajectory: TaxStrategyYearlyPoint[];
}

export interface TaxStrategiesRequest {
  simulation: SimulationRequest;
  heir_marginal_tax_rate: number;
  conversion_end_age: number | null;
  qcd_annual_amount: number;
  include_ss_delay: boolean;
  strategy_ids?: string[];
}

export interface TaxStrategiesResponse {
  baseline_id: string;
  best_heir_wealth_id: string;
  lowest_owner_tax_id: string;
  lowest_combined_tax_id: string;
  lowest_peak_rmd_id: string;
  rmd_start_age: number;
  conversion_end_age_used: number;
  heir_marginal_tax_rate: number;
  strategies: TaxStrategyResult[];
}

export function round2(val: number): number {
  return Math.round((val + Number.EPSILON) * 100) / 100;
}

export function round4(val: number): number {
  return Math.round((val + Number.EPSILON) * 10000) / 10000;
}

export function round6(val: number): number {
  return Math.round((val + Number.EPSILON) * 1000000) / 1000000;
}

export function defaultStateTaxConfig(raw?: Partial<StateTaxConfig>): StateTaxConfig {
  return {
    state_code: raw?.state_code ?? 'CO',
    effective_start_year: raw?.effective_start_year ?? 2026,
    effective_end_year: raw?.effective_end_year ?? null,
    effective_rate: Number(raw?.effective_rate ?? 0.044),
    exempt_social_security: raw?.exempt_social_security ?? true,
    annual_retirement_income_deduction: Number(raw?.annual_retirement_income_deduction ?? 24000),
    deduction_eligible_age: Number(raw?.deduction_eligible_age ?? 65),
    cost_of_living_multiplier: Number(raw?.cost_of_living_multiplier ?? 1.0),
  };
}

export function defaultRMDRules(raw?: Partial<RMDRules>): RMDRules {
  return {
    enabled: raw?.enabled ?? true,
    birth_year_start_ages: raw?.birth_year_start_ages ?? { 1960: 75, 1951: 73, 1900: 72 },
    manual_start_age_override: raw?.manual_start_age_override ?? null,
    exempt_roth_accounts: raw?.exempt_roth_accounts ?? true,
    annual_qcd_amount: Number(raw?.annual_qcd_amount ?? 0.0),
    qcd_start_age: Number(raw?.qcd_start_age ?? 70),
    custom_divisors: raw?.custom_divisors ?? null,
  };
}

export function defaultSpendingPhases(
  raw?: Partial<RetirementSpendingPhases>
): RetirementSpendingPhases {
  return {
    enabled: raw?.enabled ?? false,
    go_go: {
      enabled: raw?.go_go?.enabled ?? true,
      start_age: Number(raw?.go_go?.start_age ?? 63),
      end_age: Number(raw?.go_go?.end_age ?? 74),
      annual_budget_override: raw?.go_go?.annual_budget_override ?? null,
      spending_multiplier: Number(raw?.go_go?.spending_multiplier ?? 1.15),
      real_annual_drift: Number(raw?.go_go?.real_annual_drift ?? 0.0),
      healthcare_buffer_annual: Number(raw?.go_go?.healthcare_buffer_annual ?? 0.0),
    },
    slow_go: {
      enabled: raw?.slow_go?.enabled ?? true,
      start_age: Number(raw?.slow_go?.start_age ?? 75),
      end_age: Number(raw?.slow_go?.end_age ?? 84),
      annual_budget_override: raw?.slow_go?.annual_budget_override ?? null,
      spending_multiplier: Number(raw?.slow_go?.spending_multiplier ?? 0.9),
      real_annual_drift: Number(raw?.slow_go?.real_annual_drift ?? -0.01),
      healthcare_buffer_annual: Number(raw?.slow_go?.healthcare_buffer_annual ?? 4000.0),
    },
    no_go: {
      enabled: raw?.no_go?.enabled ?? true,
      start_age: Number(raw?.no_go?.start_age ?? 85),
      end_age: Number(raw?.no_go?.end_age ?? 120),
      annual_budget_override: raw?.no_go?.annual_budget_override ?? null,
      spending_multiplier: Number(raw?.no_go?.spending_multiplier ?? 0.75),
      real_annual_drift: Number(raw?.no_go?.real_annual_drift ?? 0.0),
      healthcare_buffer_annual: Number(raw?.no_go?.healthcare_buffer_annual ?? 25000.0),
    },
  };
}

export function normalizeSimulationRequest(raw: any): SimulationRequest {
  const p = raw?.parameters ?? {};
  const tc = raw?.tax_config ?? {};
  const accounts: Account[] = Array.isArray(raw?.accounts)
    ? raw.accounts.map((a: any) => ({
        id: String(a.id),
        name: String(a.name ?? 'Account'),
        tax_treatment: (a.tax_treatment ?? 'tax_deferred') as TaxTreatment,
        balance: Number(a.balance ?? 0),
        annual_contribution: Number(a.annual_contribution ?? 0),
        contribution_growth_rate: Number(a.contribution_growth_rate ?? 0),
      }))
    : [];

  const income_streams: IncomeStream[] = Array.isArray(raw?.income_streams)
    ? raw.income_streams.map((s: any) => {
        if (s.type === 'pension') {
          return {
            type: 'pension' as const,
            name: String(s.name ?? 'Pension'),
            monthly_benefit: Number(s.monthly_benefit ?? 0),
            start_age: Number(s.start_age ?? 65),
            cola_rate: Number(s.cola_rate ?? 0),
            survivor_benefit_pct: Number(s.survivor_benefit_pct ?? 0.5),
          };
        }
        return {
          type: 'social_security' as const,
          name: String(s.name ?? 'Social Security'),
          pia_monthly: Number(s.pia_monthly ?? 0),
          full_retirement_age: Number(s.full_retirement_age ?? 67.0),
          claim_age: Number(s.claim_age ?? 67),
          cola_adjusted: s.cola_adjusted ?? true,
        };
      })
    : [];

  return {
    schema_version: String(raw?.schema_version ?? '1.1'),
    scenario_name: String(raw?.scenario_name ?? 'Baseline Retirement Scenario'),
    parameters: {
      current_age: Number(p.current_age ?? 50),
      retirement_age: Number(p.retirement_age ?? 63),
      end_age: Number(p.end_age ?? 95),
      base_calendar_year: Number(p.base_calendar_year ?? 2026),
      annual_living_expenses: Number(p.annual_living_expenses ?? 85000),
      inflation_rate: Number(p.inflation_rate ?? 0.025),
      default_return_rate: Number(p.default_return_rate ?? 0.07),
      spending_phases: defaultSpendingPhases(p.spending_phases),
    },
    accounts,
    income_streams,
    tax_config: {
      filing_status: (tc.filing_status ?? 'married_filing_jointly') as FilingStatus,
      birth_year: Number(tc.birth_year ?? 1976),
      spouse_birth_year: tc.spouse_birth_year ?? null,
      switch_to_single_on_spouse_death: tc.switch_to_single_on_spouse_death ?? true,
      widows_penalty_enabled: Boolean(tc.widows_penalty_enabled ?? false),
      spouse_death_age:
        tc.spouse_death_age === null || tc.spouse_death_age === undefined || tc.spouse_death_age === ''
          ? null
          : Number(tc.spouse_death_age),
      survivor_expense_multiplier: Math.min(
        2.0,
        Math.max(0.1, Number.isFinite(Number(tc.survivor_expense_multiplier)) ? Number(tc.survivor_expense_multiplier) : 0.8)
      ),
      ss_taxation_mode: (tc.ss_taxation_mode ?? 'current_law') as SsTaxationMode,
      taxable_account_gain_ratio: Number(tc.taxable_account_gain_ratio ?? 0.5),
      rmd_rules: defaultRMDRules(tc.rmd_rules),
      state_schedules: Array.isArray(tc.state_schedules)
        ? tc.state_schedules.map((st: any) => defaultStateTaxConfig(st))
        : [],
      tax_schedules: Array.isArray(tc.tax_schedules) ? tc.tax_schedules : [],
    },
    strategy_options: raw?.strategy_options ?? {},
  };
}

export function defaultAssetClasses(): AssetClassAssumption[] {
  return [
    { id: 'us_equity', name: 'US Equities', expected_return: 0.085, volatility: 0.16 },
    { id: 'intl_equity', name: 'International Equities', expected_return: 0.08, volatility: 0.18 },
    { id: 'bonds', name: 'US Aggregate Bonds', expected_return: 0.042, volatility: 0.06 },
    { id: 'cash', name: 'Cash / Money Market', expected_return: 0.03, volatility: 0.015 },
  ];
}

export function defaultCorrelationMatrix(): number[][] {
  return [
    [1.0, 0.85, 0.15, 0.05],
    [0.85, 1.0, 0.15, 0.05],
    [0.15, 0.15, 1.0, 0.25],
    [0.05, 0.05, 0.25, 1.0],
  ];
}

export function normalizeMonteCarloSettings(raw: any): MonteCarloSettings {
  const numTrials = Number(raw?.num_trials ?? 1000);
  const rawSeed = raw?.random_seed;
  const seed =
    rawSeed === null || rawSeed === undefined || rawSeed === ''
      ? null
      : Number(rawSeed);
  return {
    num_trials: Math.min(10000, Math.max(100, Number.isFinite(numTrials) ? Math.round(numTrials) : 1000)),
    random_seed: seed !== null && Number.isFinite(seed) ? Math.trunc(seed) : null,
    inflation_volatility: Math.min(0.1, Math.max(0, Number(raw?.inflation_volatility ?? 0.012))),
    asset_classes: Array.isArray(raw?.asset_classes)
      ? raw.asset_classes
      : defaultAssetClasses(),
    correlation_matrix: Array.isArray(raw?.correlation_matrix)
      ? raw.correlation_matrix
      : defaultCorrelationMatrix(),
    account_allocations: raw?.account_allocations ?? {},
  };
}
