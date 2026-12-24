import {
  MonteCarloRequest,
  MonteCarloResponse,
  PercentileBandPoint,
  round2,
  round4,
} from '../types.ts';
import {
  computeSocialSecurityBenefit,
  selectSurvivorSocialSecurityStreamIndex,
} from './deterministic.ts';
import { resolveAnnualLivingExpenses } from './spending.ts';
import {
  applyProgressiveBrackets,
  calculateTaxableSocialSecurity,
  getWidowsPenaltyContext,
  resolveStateConfig,
  resolveTaxSchedule,
} from './taxes.ts';

// Mulberry32 fast deterministic PRNG for reproducible Monte Carlo seeds
function createRng(seed: number | null): () => number {
  if (seed === null || !Number.isFinite(seed)) {
    return Math.random;
  }
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Box-Muller transform for standard normal samples
function createNormalSampler(rand: () => number): () => number {
  let spare: number | null = null;
  return () => {
    if (spare !== null) {
      const val = spare;
      spare = null;
      return val;
    }
    let u = 0;
    let v = 0;
    while (u === 0) u = rand();
    while (v === 0) v = rand();
    const mag = Math.sqrt(-2.0 * Math.log(u));
    spare = mag * Math.sin(2.0 * Math.PI * v);
    return mag * Math.cos(2.0 * Math.PI * v);
  };
}

function percentiles(values: Float64Array, pcts: number[]): number[] {
  const sorted = Float64Array.from(values).sort();
  const n = sorted.length;
  if (n === 0) return pcts.map(() => 0);
  return pcts.map((p) => {
    const idx = (p / 100) * (n - 1);
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    const frac = idx - lo;
    return sorted[lo] * (1 - frac) + sorted[hi] * frac;
  });
}

export function runMonteCarloSimulation(req: MonteCarloRequest): MonteCarloResponse {
  const sim = req.simulation;
  const mc = req.mc_settings;
  const params = sim.parameters;
  const taxCfg = sim.tax_config;
  const spendingPhases = params.spending_phases;

  const numTrials = mc.num_trials;
  const numYears = Math.max(0, params.end_age - params.current_age + 1);
  const rand = createRng(mc.random_seed);
  const randNormal = createNormalSampler(rand);

  // Portfolio return mean & volatility from asset_classes / fallback
  let portMean: number;
  let portVol: number;

  if (mc.asset_classes && mc.asset_classes.length > 0) {
    const n = mc.asset_classes.length;
    const means = mc.asset_classes.map((ac) => ac.expected_return);
    const vols = mc.asset_classes.map((ac) => ac.volatility);
    let corr = mc.correlation_matrix;
    if (!Array.isArray(corr) || corr.length !== n || corr.some((row) => row.length !== n)) {
      corr = Array.from({ length: n }, (_, i) =>
        Array.from({ length: n }, (_, j) => (i === j ? 1.0 : 0.0))
      );
    }

    const assetIds = mc.asset_classes.map((ac) => ac.id);
    let weights: number[] | null = null;

    if (mc.account_allocations && Object.keys(mc.account_allocations).length > 0 && sim.accounts.length > 0) {
      const totalBal = sim.accounts.reduce((s, a) => s + a.balance, 0);
      if (totalBal > 0) {
        const agg = new Array<number>(n).fill(0);
        let matched = false;
        for (const acct of sim.accounts) {
          const alloc = mc.account_allocations[acct.id];
          if (alloc) {
            const wAcct = assetIds.map((aid) => Number(alloc[aid] ?? 0));
            const wSum = wAcct.reduce((s, v) => s + v, 0);
            if (wSum > 0) {
              const balShare = acct.balance / totalBal;
              for (let i = 0; i < n; i++) {
                agg[i] += balShare * (wAcct[i] / wSum);
              }
              matched = true;
            }
          }
        }
        const aggSum = agg.reduce((s, v) => s + v, 0);
        if (matched && aggSum > 0) {
          weights = agg.map((v) => v / aggSum);
        }
      }
    }

    if (!weights) {
      weights = n === 4 ? [0.5, 0.2, 0.25, 0.05] : new Array<number>(n).fill(1 / n);
    }

    portMean = 0;
    for (let i = 0; i < n; i++) {
      portMean += weights[i] * means[i];
    }

    let variance = 0;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        variance += weights[i] * weights[j] * vols[i] * vols[j] * corr[i][j];
      }
    }
    portVol = Math.sqrt(Math.max(0, variance));
  } else {
    portMean = params.default_return_rate;
    portVol = 0.12;
  }

  const initialTotal = sim.accounts.reduce((s, a) => s + a.balance, 0);
  const portfolios = new Float64Array(numTrials).fill(initialTotal);
  const cumInflation = new Float64Array(numTrials).fill(1.0);
  const lifetimeTaxes = new Float64Array(numTrials).fill(0.0);
  const hadShortfall = new Uint8Array(numTrials);
  const retDatePortfolios = new Float64Array(numTrials).fill(initialTotal);
  const taxesThisYear = new Float64Array(numTrials);

  const trajectory: PercentileBandPoint[] = [];

  for (let yearIdx = 0; yearIdx < numYears; yearIdx++) {
    const age = params.current_age + yearIdx;
    const calYear = params.base_calendar_year + yearIdx;
    const activeState = resolveStateConfig(calYear, taxCfg.state_schedules);

    const yearlyContribTotal =
      age < params.retirement_age
        ? sim.accounts.reduce(
            (s, a) =>
              s +
              Number(a.annual_contribution) *
                Math.pow(1.0 + Number(a.contribution_growth_rate ?? 0.0), yearIdx),
            0
          )
        : 0;

    // Widow's penalty context for this age (MFJ stays through year of death; switches after)
    const wp = getWidowsPenaltyContext(age, taxCfg);
    const activeSchedule = resolveTaxSchedule(calYear, taxCfg.tax_schedules);
    const effStatus = wp.effectiveFilingStatus;
    const ordBrackets = activeSchedule.ordinary_brackets[effStatus];
    const baseStdDed =
      activeSchedule.standard_deduction[effStatus] +
      (age >= 65 ? activeSchedule.age_65_extra_deduction[effStatus] : 0.0);
    const baseToStartFactor = activeSchedule.index_brackets_to_inflation
      ? Math.pow(
          1.0 + params.inflation_rate,
          Math.max(0, params.base_calendar_year - activeSchedule.base_year)
        )
      : 1.0;

    // Resolve scalar real spending factor for age
    let unitNominal = 0;
    if (age >= params.retirement_age) {
      [unitNominal] = resolveAnnualLivingExpenses(
        age,
        params.retirement_age,
        params.annual_living_expenses,
        1.0,
        activeState.cost_of_living_multiplier,
        spendingPhases
      );
      unitNominal *= wp.survivorExpenseMultiplier;
    }

    // Precompute age-invariant fixed income components (keep highest SS & apply pension survivor % in survivor years)
    const baseInf = Math.pow(1.0 + params.inflation_rate, yearIdx);
    const survivorSsIdx = wp.isSurvivorYear
      ? selectSurvivorSocialSecurityStreamIndex(sim.income_streams, age, baseInf)
      : -1;
    let baseSsCola = 0;
    let baseSsFlat = 0;
    let pensionIncome = 0;
    for (let i = 0; i < sim.income_streams.length; i++) {
      const stream = sim.income_streams[i];
      if (stream.type === 'social_security' && age >= stream.claim_age) {
        if (survivorSsIdx !== -1 && i !== survivorSsIdx) {
          continue;
        }
        const baseSs = computeSocialSecurityBenefit(stream, age, 1.0);
        if (stream.cola_adjusted ?? true) {
          baseSsCola += baseSs;
        } else {
          baseSsFlat += baseSs;
        }
      } else if (stream.type === 'pension' && age >= stream.start_age) {
        const yrs = age - stream.start_age;
        let annualPension = stream.monthly_benefit * 12.0 * Math.pow(1.0 + stream.cola_rate, yrs);
        if (wp.isSurvivorYear) {
          annualPension *= Math.min(1.0, Math.max(0.0, stream.survivor_benefit_pct ?? 0.5));
        }
        pensionIncome += annualPension;
      }
    }

    const ssMode = taxCfg.ss_taxation_mode ?? 'current_law';
    const dedEligible = age >= activeState.deduction_eligible_age;
    const isRetired = age >= params.retirement_age;
    const isRetAge = age === params.retirement_age;

    let aliveCount = 0;

    for (let t = 0; t < numTrials; t++) {
      const r = portMean + portVol * randNormal();
      const infShock = params.inflation_rate + mc.inflation_volatility * randNormal();

      if (yearIdx > 0) {
        cumInflation[t] *= Math.max(0.95, 1.0 + infShock);
      }

      let p = portfolios[t] * (1.0 + r);
      if (yearlyContribTotal > 0) {
        p += yearlyContribTotal;
      }

      if (isRetAge) {
        retDatePortfolios[t] = p;
      }

      const inf = cumInflation[t];
      const expenses = isRetired ? unitNominal * inf : 0;
      const ssInc = baseSsCola * inf + baseSsFlat;
      const fixedInc = ssInc + pensionIncome;
      const netWithdrawal = Math.max(0.0, expenses - fixedInc);

      const bracketIndex = activeSchedule.index_brackets_to_inflation
        ? baseToStartFactor * inf
        : 1.0;
      const ordinaryExSs = netWithdrawal + pensionIncome;
      const taxableSs = calculateTaxableSocialSecurity(
        ssInc,
        ordinaryExSs,
        0.0,
        effStatus,
        ssMode
      );
      const stdDed = baseStdDed * bracketIndex;
      const fedTaxable = Math.max(0.0, ordinaryExSs + taxableSs - stdDed);
      const [fedOrdTax] = applyProgressiveBrackets(fedTaxable, ordBrackets, bracketIndex, 0.0);
      const fedTax = fedOrdTax * activeSchedule.surtax_multiplier;

      let stateBaseEst = ordinaryExSs;
      if (!activeState.exempt_social_security) {
        stateBaseEst += taxableSs;
      }
      if (dedEligible) {
        stateBaseEst = Math.max(
          0.0,
          stateBaseEst - activeState.annual_retirement_income_deduction * inf
        );
      }
      const tax = fedTax + stateBaseEst * activeState.effective_rate;
      taxesThisYear[t] = tax;

      if (isRetired) {
        lifetimeTaxes[t] += tax;
        p -= netWithdrawal + tax;
      } else {
        lifetimeTaxes[t] += Math.min(fixedInc, tax);
      }

      if (p < 0.0) {
        hadShortfall[t] = 1;
        p = 0.0;
      }

      portfolios[t] = p;
      if (p > 0.0) {
        aliveCount += 1;
      }
    }

    const [p10, p25, p50, p75, p90] = percentiles(portfolios, [10, 25, 50, 75, 90]);
    const [medianTax] = percentiles(taxesThisYear, [50]);
    const survivalRate = numTrials > 0 ? aliveCount / numTrials : 0;

    trajectory.push({
      year_index: yearIdx,
      calendar_year: calYear,
      age,
      p10_portfolio: round2(p10),
      p25_portfolio: round2(p25),
      p50_portfolio: round2(p50),
      p75_portfolio: round2(p75),
      p90_portfolio: round2(p90),
      p50_taxes_paid: round2(medianTax),
      survival_rate_at_age: round4(survivalRate),
    });
  }

  let noShortfallCount = 0;
  let preservedCount = 0;
  for (let t = 0; t < numTrials; t++) {
    if (hadShortfall[t] === 0) noShortfallCount++;
    if (portfolios[t] >= retDatePortfolios[t]) preservedCount++;
  }

  const successRate = numTrials > 0 ? noShortfallCount / numTrials : 0;
  const preservationRate = numTrials > 0 ? preservedCount / numTrials : 0;
  const [termP10, termP50, termP90] = percentiles(portfolios, [10, 50, 90]);
  const [medLifetimeTax] = percentiles(lifetimeTaxes, [50]);

  return {
    num_trials: numTrials,
    probability_of_success: round4(successRate),
    principal_preservation_rate: round4(preservationRate),
    median_terminal_portfolio: round2(termP50),
    p10_terminal_portfolio: round2(termP10),
    p90_terminal_portfolio: round2(termP90),
    median_lifetime_taxes: round2(medLifetimeTax),
    trajectory,
  };
}
