import {
  FilingStatus,
  RMDRules,
  StateTaxConfig,
  TaxBracket,
  TaxConfiguration,
  TaxSchedule,
  defaultStateTaxConfig,
  round2,
  round4,
} from '../types.ts';

// IRS Uniform Lifetime Table (Publication 590-B)
export const IRS_UNIFORM_LIFETIME_TABLE: Record<number, number> = {
  72: 27.4, 73: 26.5, 74: 25.5, 75: 24.6, 76: 23.7, 77: 22.9, 78: 22.0, 79: 21.1,
  80: 20.2, 81: 19.4, 82: 18.5, 83: 17.7, 84: 16.8, 85: 16.0, 86: 15.2, 87: 14.4,
  88: 13.7, 89: 12.9, 90: 12.2, 91: 11.5, 92: 10.8, 93: 10.1, 94: 9.5, 95: 8.9,
  96: 8.4, 97: 7.8, 98: 7.3, 99: 6.8, 100: 6.4, 101: 6.0, 102: 5.6, 103: 5.2,
  104: 4.9, 105: 4.6, 106: 4.3, 107: 4.1, 108: 3.9, 109: 3.7, 110: 3.5,
};

// Estimated 2026 baseline first Medicare IRMAA surcharge MAGI cliff (2-year lookback starts at age 63)
export function getIrmaaTier1Threshold(
  calendarYear: number,
  filingStatus: FilingStatus,
  inflationRate: number,
  baseCalendarYear = 2026
): number {
  const baseThreshold = filingStatus === 'married_filing_jointly' ? 218000.0 : 109000.0;
  const elapsed = Math.max(0, calendarYear - baseCalendarYear);
  return baseThreshold * Math.pow(1.0 + inflationRate, elapsed);
}

export interface WidowsPenaltyContext {
  isSurvivorYear: boolean;
  effectiveFilingStatus: FilingStatus;
  survivorExpenseMultiplier: number;
}

/**
 * IRS rule: Married Filing Jointly remains available for the entire tax year of death.
 * Widow's penalty adjustments (Single status, survivor cash flows, expense multiplier)
 * activate in years strictly after spouse_death_age.
 */
export function getWidowsPenaltyContext(
  age: number,
  taxCfg: TaxConfiguration
): WidowsPenaltyContext {
  const active =
    taxCfg.widows_penalty_enabled === true &&
    taxCfg.filing_status === 'married_filing_jointly' &&
    taxCfg.spouse_death_age !== null &&
    taxCfg.spouse_death_age !== undefined &&
    age > taxCfg.spouse_death_age;

  if (!active) {
    return {
      isSurvivorYear: false,
      effectiveFilingStatus: taxCfg.filing_status,
      survivorExpenseMultiplier: 1.0,
    };
  }

  return {
    isSurvivorYear: true,
    effectiveFilingStatus: taxCfg.switch_to_single_on_spouse_death ? 'single' : taxCfg.filing_status,
    survivorExpenseMultiplier: Number.isFinite(taxCfg.survivor_expense_multiplier)
      ? taxCfg.survivor_expense_multiplier
      : 0.8,
  };
}

export function getDefault2026Schedule(): TaxSchedule {
  return {
    regime_id: 'fed_2026_baseline',
    name: '2026 Federal Baseline',
    base_year: 2026,
    effective_start_year: 2026,
    effective_end_year: null,
    index_brackets_to_inflation: true,
    surtax_multiplier: 1.0,
    standard_deduction: {
      single: 16100.0,
      married_filing_jointly: 32200.0,
      head_of_household: 24150.0,
    },
    age_65_extra_deduction: {
      single: 2050.0,
      married_filing_jointly: 3300.0,
      head_of_household: 2050.0,
    },
    ordinary_brackets: {
      single: [
        { rate: 0.10, up_to: 12400 },
        { rate: 0.12, up_to: 50400 },
        { rate: 0.22, up_to: 105700 },
        { rate: 0.24, up_to: 201775 },
        { rate: 0.32, up_to: 256225 },
        { rate: 0.35, up_to: 640600 },
        { rate: 0.37, up_to: null },
      ],
      married_filing_jointly: [
        { rate: 0.10, up_to: 24800 },
        { rate: 0.12, up_to: 100800 },
        { rate: 0.22, up_to: 211400 },
        { rate: 0.24, up_to: 403550 },
        { rate: 0.32, up_to: 512450 },
        { rate: 0.35, up_to: 768700 },
        { rate: 0.37, up_to: null },
      ],
      head_of_household: [
        { rate: 0.10, up_to: 17700 },
        { rate: 0.12, up_to: 67450 },
        { rate: 0.22, up_to: 105700 },
        { rate: 0.24, up_to: 201750 },
        { rate: 0.32, up_to: 256200 },
        { rate: 0.35, up_to: 640600 },
        { rate: 0.37, up_to: null },
      ],
    },
    cap_gains_brackets: {
      single: [
        { rate: 0.00, up_to: 49450 },
        { rate: 0.15, up_to: 545500 },
        { rate: 0.20, up_to: null },
      ],
      married_filing_jointly: [
        { rate: 0.00, up_to: 98900 },
        { rate: 0.15, up_to: 613700 },
        { rate: 0.20, up_to: null },
      ],
      head_of_household: [
        { rate: 0.00, up_to: 66200 },
        { rate: 0.15, up_to: 579600 },
        { rate: 0.20, up_to: null },
      ],
    },
    niit_rate: 0.038,
    niit_threshold: {
      single: 200000.0,
      married_filing_jointly: 250000.0,
      head_of_household: 200000.0,
    },
    index_niit_threshold: false,
  };
}

export function resolveTaxSchedule(
  calendarYear: number,
  schedules: TaxSchedule[]
): TaxSchedule {
  if (!schedules || schedules.length === 0) {
    return getDefault2026Schedule();
  }
  const ordered = [...schedules].sort(
    (a, b) => a.effective_start_year - b.effective_start_year
  );
  for (const sched of ordered) {
    const endOk =
      sched.effective_end_year === null ||
      sched.effective_end_year === undefined ||
      calendarYear <= sched.effective_end_year;
    if (sched.effective_start_year <= calendarYear && endOk) {
      return sched;
    }
  }
  const prior = ordered.filter((s) => s.effective_start_year <= calendarYear);
  if (prior.length > 0) {
    return prior[prior.length - 1];
  }
  return getDefault2026Schedule();
}

export function resolveStateConfig(
  calendarYear: number,
  stateSchedules: StateTaxConfig[]
): StateTaxConfig {
  if (!stateSchedules || stateSchedules.length === 0) {
    return defaultStateTaxConfig();
  }
  const ordered = [...stateSchedules].sort(
    (a, b) => a.effective_start_year - b.effective_start_year
  );
  for (const stateCfg of ordered) {
    const endOk =
      stateCfg.effective_end_year === null ||
      stateCfg.effective_end_year === undefined ||
      calendarYear <= stateCfg.effective_end_year;
    if (stateCfg.effective_start_year <= calendarYear && endOk) {
      return stateCfg;
    }
  }
  const prior = ordered.filter((s) => s.effective_start_year <= calendarYear);
  if (prior.length > 0) {
    return prior[prior.length - 1];
  }
  return defaultStateTaxConfig();
}

export function getRmdStartAge(birthYear: number, rules: RMDRules): number {
  if (rules.manual_start_age_override !== null && rules.manual_start_age_override !== undefined) {
    return rules.manual_start_age_override;
  }
  const keys = Object.keys(rules.birth_year_start_ages)
    .map(Number)
    .sort((a, b) => b - a);
  for (const minBirthYear of keys) {
    if (birthYear >= minBirthYear) {
      return rules.birth_year_start_ages[minBirthYear];
    }
  }
  return 73;
}

export function calculateRmdAmount(
  age: number,
  priorYearEndBalance: number,
  birthYear: number,
  rules: RMDRules
): number {
  if (!rules.enabled || priorYearEndBalance <= 0) {
    return 0.0;
  }
  const startAge = getRmdStartAge(birthYear, rules);
  if (age < startAge) {
    return 0.0;
  }
  const table = rules.custom_divisors ?? IRS_UNIFORM_LIFETIME_TABLE;
  const divisor = table[age] ?? (age > 110 ? 3.5 : 27.4);
  return priorYearEndBalance / divisor;
}

export function calculateTaxableSocialSecurity(
  grossSs: number,
  otherOrdinaryIncome: number,
  capGainsIncome: number,
  filingStatus: FilingStatus,
  mode: string
): number {
  if (grossSs <= 0 || mode === 'exempt') {
    return 0.0;
  }
  if (mode === 'flat_85_pct') {
    return grossSs * 0.85;
  }

  const provisionalIncome = otherOrdinaryIncome + capGainsIncome + 0.5 * grossSs;
  const [baseThresh, upperThresh] =
    filingStatus === 'married_filing_jointly' ? [32000.0, 44000.0] : [25000.0, 34000.0];

  if (provisionalIncome <= baseThresh) {
    return 0.0;
  }
  if (provisionalIncome <= upperThresh) {
    const taxable = 0.5 * (provisionalIncome - baseThresh);
    return Math.min(taxable, 0.5 * grossSs);
  }
  const basePortion = 0.5 * (upperThresh - baseThresh);
  const excessPortion = 0.85 * (provisionalIncome - upperThresh);
  return Math.min(basePortion + excessPortion, 0.85 * grossSs);
}

export function applyProgressiveBrackets(
  taxableAmount: number,
  brackets: TaxBracket[],
  indexFactor: number,
  startingIncomeFloor = 0.0
): [number, number] {
  if (taxableAmount <= 0) {
    return [0.0, brackets.length > 0 ? brackets[0].rate : 0.0];
  }

  let tax = 0.0;
  let marginalRate = brackets[0].rate;
  let prevLimit = 0.0;
  const incomeCeiling = startingIncomeFloor + taxableAmount;

  for (const bracket of brackets) {
    const limit =
      bracket.up_to !== null && bracket.up_to !== undefined
        ? bracket.up_to * indexFactor
        : Infinity;
    if (incomeCeiling <= prevLimit) {
      break;
    }

    const bandStart = Math.max(prevLimit, startingIncomeFloor);
    const bandEnd = Math.min(limit, incomeCeiling);

    if (bandEnd > bandStart) {
      tax += (bandEnd - bandStart) * bracket.rate;
      marginalRate = bracket.rate;
    }

    prevLimit = limit;
  }

  return [tax, marginalRate];
}

export interface AnnualTaxResult {
  federal_tax: number;
  state_tax: number;
  state_code: string;
  total_tax: number;
  agi: number;
  taxable_ss: number;
  marginal_rate: number;
}

export function calculateAnnualTaxes(
  calendarYear: number,
  age: number,
  inflationFactor: number,
  ordinaryIncomeExSs: number,
  grossSsIncome: number,
  capGainsIncome: number,
  qcdAmount: number,
  taxConfig: TaxConfiguration,
  baseCalendarYear = 2026,
  inflationRate: number | null = null
): AnnualTaxResult {
  const schedule = resolveTaxSchedule(calendarYear, taxConfig.tax_schedules);
  const stateCfg = resolveStateConfig(calendarYear, taxConfig.state_schedules);
  const status = taxConfig.filing_status;

  const yearsFromBase = Math.max(0, calendarYear - schedule.base_year);
  let annualInf: number;
  if (inflationRate !== null) {
    annualInf = inflationRate;
  } else {
    const elapsed = calendarYear - baseCalendarYear;
    annualInf =
      elapsed > 0 && inflationFactor > 0
        ? Math.pow(inflationFactor, 1.0 / elapsed) - 1.0
        : 0.025;
  }

  const bracketIndex = schedule.index_brackets_to_inflation
    ? Math.pow(1.0 + annualInf, yearsFromBase)
    : 1.0;

  const taxableOrdinaryExSs = Math.max(0.0, ordinaryIncomeExSs - Math.max(0.0, qcdAmount));

  // 1. Determine Taxable Social Security
  const taxableSs = calculateTaxableSocialSecurity(
    grossSsIncome,
    taxableOrdinaryExSs,
    capGainsIncome,
    status,
    taxConfig.ss_taxation_mode
  );

  const agi = taxableOrdinaryExSs + taxableSs + capGainsIncome;

  // 2. Standard Deduction (indexed + age 65 bonus)
  let stdDed = schedule.standard_deduction[status] * bracketIndex;
  if (age >= 65) {
    stdDed += schedule.age_65_extra_deduction[status] * bracketIndex;
  }

  const totalOrdinary = taxableOrdinaryExSs + taxableSs;
  const taxableOrdinary = Math.max(0.0, totalOrdinary - stdDed);
  const unusedDeduction = Math.max(0.0, stdDed - totalOrdinary);
  const taxableCapGains = Math.max(0.0, capGainsIncome - unusedDeduction);

  // 3. Federal Ordinary Income Tax
  const [fedOrdinaryTax, marginalRate] = applyProgressiveBrackets(
    taxableOrdinary,
    schedule.ordinary_brackets[status],
    bracketIndex,
    0.0
  );

  // 4. Federal Capital Gains Tax (stacked on top of taxable_ordinary)
  const [fedCgTax] = applyProgressiveBrackets(
    taxableCapGains,
    schedule.cap_gains_brackets[status],
    bracketIndex,
    taxableOrdinary
  );

  // 5. Net Investment Income Tax (NIIT - 3.8%)
  const niitThresh =
    schedule.niit_threshold[status] * (schedule.index_niit_threshold ? bracketIndex : 1.0);
  const niitExcess = Math.max(0.0, agi - niitThresh);
  const niitTax = Math.min(capGainsIncome, niitExcess) * schedule.niit_rate;

  const federalTotal = (fedOrdinaryTax + fedCgTax + niitTax) * schedule.surtax_multiplier;

  // 6. State Income Tax
  let stateTaxable = taxableOrdinaryExSs + capGainsIncome;
  if (!stateCfg.exempt_social_security) {
    stateTaxable += taxableSs;
  }
  if (age >= stateCfg.deduction_eligible_age) {
    stateTaxable = Math.max(
      0.0,
      stateTaxable - stateCfg.annual_retirement_income_deduction * inflationFactor
    );
  }

  const stateTax = stateTaxable * stateCfg.effective_rate;

  return {
    federal_tax: round2(federalTotal),
    state_tax: round2(stateTax),
    state_code: stateCfg.state_code,
    total_tax: round2(federalTotal + stateTax),
    agi: round2(agi),
    taxable_ss: round2(taxableSs),
    marginal_rate: round4(marginalRate * schedule.surtax_multiplier),
  };
}
