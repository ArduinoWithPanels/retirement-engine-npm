import {
  DeterministicStrategyOverrides,
  IncomeStream,
  RothFillMode,
  SimulationRequest,
  SimulationResponse,
  SocialSecurityStream,
  TaxConfiguration,
  WithdrawalOrder,
  YearlyProjection,
  round2,
  round4,
  round6,
} from '../types.ts';
import { resolveAnnualLivingExpenses } from './spending.ts';
import {
  AnnualTaxResult,
  calculateAnnualTaxes,
  calculateRmdAmount,
  getIrmaaTier1Threshold,
  getRmdStartAge,
  getWidowsPenaltyContext,
  resolveStateConfig,
  resolveTaxSchedule,
} from './taxes.ts';

/**
 * Returns the index (within `streams`) of the Social Security stream with the
 * highest projected annual benefit for survivor benefit purposes, or -1 if
 * fewer than 2 Social Security streams exist.
 */
export function selectSurvivorSocialSecurityStreamIndex(
  streams: IncomeStream[],
  evalAge: number,
  inflationFactor: number
): number {
  const ssIndices: number[] = [];
  for (let i = 0; i < streams.length; i++) {
    if (streams[i].type === 'social_security') {
      ssIndices.push(i);
    }
  }
  if (ssIndices.length < 2) {
    return -1;
  }
  let bestIdx = ssIndices[0];
  let bestAmt = -1;
  for (const idx of ssIndices) {
    const s = streams[idx] as SocialSecurityStream;
    const amt = computeSocialSecurityBenefit(s, Math.max(evalAge, s.claim_age), inflationFactor);
    if (amt > bestAmt) {
      bestAmt = amt;
      bestIdx = idx;
    }
  }
  return bestIdx;
}

export function computeSocialSecurityBenefit(
  stream: SocialSecurityStream,
  age: number,
  inflationFactor: number
): number {
  if (age < stream.claim_age) {
    return 0.0;
  }
  const monthsDiff = (stream.claim_age - stream.full_retirement_age) * 12.0;
  let factor: number;
  if (monthsDiff < 0) {
    const early = Math.abs(monthsDiff);
    const reduction =
      Math.min(early, 36) * (5.0 / 9.0 / 100.0) +
      Math.max(0.0, early - 36) * (5.0 / 12.0 / 100.0);
    factor = Math.max(0.7, 1.0 - reduction);
  } else {
    factor = 1.0 + monthsDiff * (2.0 / 3.0 / 100.0);
  }

  let annual = stream.pia_monthly * 12.0 * factor;
  if (stream.cola_adjusted ?? true) {
    annual *= inflationFactor;
  }
  return annual;
}

function withdrawFromTreatment(
  balances: Record<string, number>,
  treatments: Record<string, string>,
  treatmentType: string,
  amount: number
): number {
  if (amount <= 0) {
    return 0.0;
  }
  let remaining = amount;
  let takenTotal = 0.0;
  for (const [aid, tType] of Object.entries(treatments)) {
    if (tType === treatmentType && balances[aid] > 0) {
      const take = Math.min(balances[aid], remaining);
      balances[aid] -= take;
      remaining -= take;
      takenTotal += take;
      if (remaining <= 1e-9) {
        break;
      }
    }
  }
  return takenTotal;
}

function withdrawOrdered(
  balances: Record<string, number>,
  treatments: Record<string, string>,
  amount: number,
  order: readonly string[] = ['taxable', 'tax_deferred', 'tax_free']
): [number, number, number, number] {
  let remaining = Math.max(0.0, amount);
  const taken: Record<string, number> = {
    taxable: 0.0,
    tax_deferred: 0.0,
    tax_free: 0.0,
  };
  for (const tType of order) {
    if (remaining <= 1e-9) {
      break;
    }
    const got = withdrawFromTreatment(balances, treatments, tType, remaining);
    taken[tType] += got;
    remaining -= got;
  }
  return [taken.taxable, taken.tax_deferred, taken.tax_free, Math.max(0.0, remaining)];
}

function withdrawProRata(
  balances: Record<string, number>,
  treatments: Record<string, string>,
  amount: number
): [number, number, number, number] {
  const needed = Math.max(0.0, amount);
  if (needed <= 0) {
    return [0.0, 0.0, 0.0, 0.0];
  }

  const bucketTotals: Record<string, number> = {
    taxable: 0.0,
    tax_deferred: 0.0,
    tax_free: 0.0,
  };
  for (const [aid, tType] of Object.entries(treatments)) {
    if (tType in bucketTotals && balances[aid] > 0) {
      bucketTotals[tType] += balances[aid];
    }
  }

  const totalAvail =
    bucketTotals.taxable + bucketTotals.tax_deferred + bucketTotals.tax_free;
  if (totalAvail <= 1e-9) {
    return [0.0, 0.0, 0.0, needed];
  }

  const targetTotal = Math.min(needed, totalAvail);
  const taken: Record<string, number> = {
    taxable: 0.0,
    tax_deferred: 0.0,
    tax_free: 0.0,
  };
  let remaining = needed;

  for (const tType of ['taxable', 'tax_deferred', 'tax_free'] as const) {
    const share = bucketTotals[tType] / totalAvail;
    const desired = targetTotal * share;
    const got = withdrawFromTreatment(balances, treatments, tType, desired);
    taken[tType] += got;
    remaining -= got;
  }

  if (remaining > 1e-6) {
    const [t2, d2, r2, rem2] = withdrawOrdered(balances, treatments, remaining);
    taken.taxable += t2;
    taken.tax_deferred += d2;
    taken.tax_free += r2;
    remaining = rem2;
  }

  return [taken.taxable, taken.tax_deferred, taken.tax_free, Math.max(0.0, remaining)];
}

function resolveWithdrawalTuple(order: WithdrawalOrder): readonly string[] {
  switch (order) {
    case 'deferred_first':
      return ['tax_deferred', 'taxable', 'tax_free'];
    case 'roth_first':
      return ['tax_free', 'taxable', 'tax_deferred'];
    case 'taxable_first':
    default:
      return ['taxable', 'tax_deferred', 'tax_free'];
  }
}

function withdrawByStrategy(
  balances: Record<string, number>,
  treatments: Record<string, string>,
  amount: number,
  order: WithdrawalOrder
): [number, number, number, number] {
  if (order === 'pro_rata') {
    return withdrawProRata(balances, treatments, amount);
  }
  return withdrawOrdered(balances, treatments, amount, resolveWithdrawalTuple(order));
}

function depositToTreatment(
  balances: Record<string, number>,
  treatments: Record<string, string>,
  treatmentType: string,
  amount: number,
  fallbackId: string
): void {
  if (amount <= 0) {
    return;
  }
  for (const [aid, tType] of Object.entries(treatments)) {
    if (tType === treatmentType) {
      balances[aid] += amount;
      return;
    }
  }
  treatments[fallbackId] = treatmentType;
  balances[fallbackId] = (balances[fallbackId] ?? 0.0) + amount;
}

function computeStandardDeduction(
  calendarYear: number,
  age: number,
  inflationRate: number,
  taxCfg: TaxConfiguration
): number {
  const schedule = resolveTaxSchedule(calendarYear, taxCfg.tax_schedules);
  const status = taxCfg.filing_status;
  const yearsFromBase = Math.max(0, calendarYear - schedule.base_year);
  const bracketIndex = schedule.index_brackets_to_inflation
    ? Math.pow(1.0 + inflationRate, yearsFromBase)
    : 1.0;

  let stdDed = schedule.standard_deduction[status] * bracketIndex;
  if (age >= 65) {
    stdDed += schedule.age_65_extra_deduction[status] * bracketIndex;
  }
  return stdDed;
}

function computeBracketConversionRoom(
  calendarYear: number,
  age: number,
  inflationRate: number,
  currentOrdinaryExSs: number,
  taxableSs: number,
  taxCfg: TaxConfiguration,
  targetCeilingRate: number
): number {
  const schedule = resolveTaxSchedule(calendarYear, taxCfg.tax_schedules);
  const status = taxCfg.filing_status;
  const yearsFromBase = Math.max(0, calendarYear - schedule.base_year);
  const bracketIndex = schedule.index_brackets_to_inflation
    ? Math.pow(1.0 + inflationRate, yearsFromBase)
    : 1.0;

  const stdDed = computeStandardDeduction(calendarYear, age, inflationRate, taxCfg);

  let targetCeiling = 0.0;
  for (const b of schedule.ordinary_brackets[status]) {
    if (b.rate <= targetCeilingRate && b.up_to !== null && b.up_to !== undefined) {
      targetCeiling = b.up_to * bracketIndex;
    }
  }

  if (targetCeiling <= 0) {
    return 0.0;
  }

  const currentTaxableOrd = Math.max(0.0, currentOrdinaryExSs + taxableSs - stdDed);
  return Math.max(0.0, targetCeiling - currentTaxableOrd);
}

function readEffectiveOverrides(
  req: SimulationRequest,
  rothConversionCeiling: number | null,
  rothConversionEndAge: number | null,
  explicit?: DeterministicStrategyOverrides
): Required<
  Pick<
    DeterministicStrategyOverrides,
    'withdrawal_order' | 'roth_fill_mode' | 'conversion_tax_source'
  >
> &
  DeterministicStrategyOverrides {
  const opts = req.strategy_options ?? {};
  const validOrders: WithdrawalOrder[] = [
    'taxable_first',
    'deferred_first',
    'pro_rata',
    'roth_first',
  ];
  const rawOrder = explicit?.withdrawal_order ?? opts.withdrawal_order;
  const withdrawal_order: WithdrawalOrder =
    typeof rawOrder === 'string' && validOrders.includes(rawOrder as WithdrawalOrder)
      ? (rawOrder as WithdrawalOrder)
      : 'taxable_first';

  const validFillModes: RothFillMode[] = ['none', 'bracket', 'std_deduction', 'irmaa_cap'];
  const rawFill = explicit?.roth_fill_mode ?? opts.roth_fill_mode;
  let roth_fill_mode: RothFillMode =
    typeof rawFill === 'string' && validFillModes.includes(rawFill as RothFillMode)
      ? (rawFill as RothFillMode)
      : 'none';

  const rawCeiling =
    explicit?.roth_conversion_ceiling !== undefined
      ? explicit.roth_conversion_ceiling
      : rothConversionCeiling !== null
      ? rothConversionCeiling
      : typeof opts.roth_conversion_ceiling === 'number'
      ? opts.roth_conversion_ceiling
      : null;

  if (roth_fill_mode === 'none' && rawCeiling !== null && rawCeiling > 0) {
    roth_fill_mode = 'bracket';
  }

  const rawEndAge =
    explicit?.roth_conversion_end_age !== undefined
      ? explicit.roth_conversion_end_age
      : rothConversionEndAge !== null
      ? rothConversionEndAge
      : typeof opts.roth_conversion_end_age === 'number'
      ? opts.roth_conversion_end_age
      : null;

  const qcd_annual_override =
    explicit?.qcd_annual_override !== undefined
      ? explicit.qcd_annual_override
      : typeof opts.qcd_annual_override === 'number'
      ? opts.qcd_annual_override
      : null;

  const qcd_start_age_override =
    explicit?.qcd_start_age_override !== undefined
      ? explicit.qcd_start_age_override
      : typeof opts.qcd_start_age_override === 'number'
      ? opts.qcd_start_age_override
      : null;

  const ss_claim_age_override =
    explicit?.ss_claim_age_override !== undefined
      ? explicit.ss_claim_age_override
      : typeof opts.ss_claim_age_override === 'number'
      ? opts.ss_claim_age_override
      : null;

  const conversion_tax_source =
    explicit?.conversion_tax_source === 'deferred_first' ||
    opts.conversion_tax_source === 'deferred_first'
      ? 'deferred_first'
      : 'outside_first';

  return {
    withdrawal_order,
    roth_fill_mode,
    roth_conversion_ceiling: rawCeiling,
    roth_conversion_end_age: rawEndAge,
    qcd_annual_override,
    qcd_start_age_override,
    ss_claim_age_override,
    conversion_tax_source,
  };
}

export function runDeterministicSimulation(
  req: SimulationRequest,
  rothConversionCeiling: number | null = null,
  rothConversionEndAge: number | null = null,
  strategyOverrides?: DeterministicStrategyOverrides
): SimulationResponse {
  const params = req.parameters;
  const taxCfg = req.tax_config;
  const spendingPhases = params.spending_phases;
  const eff = readEffectiveOverrides(
    req,
    rothConversionCeiling,
    rothConversionEndAge,
    strategyOverrides
  );

  let balances: Record<string, number> = {};
  const treatments: Record<string, string> = {};
  const contribs: Record<string, number> = {};
  const contribGrowth: Record<string, number> = {};

  for (const a of req.accounts) {
    balances[a.id] = Number(a.balance);
    treatments[a.id] = String(a.tax_treatment);
    contribs[a.id] = Number(a.annual_contribution);
    contribGrowth[a.id] = Number(a.contribution_growth_rate ?? 0.0);
  }

  const rmdStartAge = getRmdStartAge(taxCfg.birth_year, taxCfg.rmd_rules);
  const convEndAge =
    eff.roth_conversion_end_age !== null && eff.roth_conversion_end_age !== undefined
      ? eff.roth_conversion_end_age
      : rmdStartAge;

  const qcdAmountCfg =
    eff.qcd_annual_override !== null && eff.qcd_annual_override !== undefined
      ? eff.qcd_annual_override
      : taxCfg.rmd_rules.annual_qcd_amount;
  const qcdStartAge =
    eff.qcd_start_age_override !== null && eff.qcd_start_age_override !== undefined
      ? eff.qcd_start_age_override
      : taxCfg.rmd_rules.qcd_start_age;

  const effectiveStreams: IncomeStream[] =
    eff.ss_claim_age_override !== null && eff.ss_claim_age_override !== undefined
      ? req.income_streams.map((s) =>
          s.type === 'social_security'
            ? { ...s, claim_age: Math.min(70, Math.max(62, eff.ss_claim_age_override!)) }
            : s
        )
      : req.income_streams;

  const projections: YearlyProjection[] = [];
  let lifetimeTaxes = 0.0;
  let shortfallYears = 0;

  const numYears = Math.max(0, params.end_age - params.current_age + 1);
  for (let yearIdx = 0; yearIdx < numYears; yearIdx++) {
    const age = params.current_age + yearIdx;
    const calYear = params.base_calendar_year + yearIdx;
    const inflationFactor = Math.pow(1.0 + params.inflation_rate, yearIdx);
    const activeState = resolveStateConfig(calYear, taxCfg.state_schedules);

    let priorDeferredTotal = 0.0;
    for (const [aid, t] of Object.entries(treatments)) {
      if (t === 'tax_deferred') {
        priorDeferredTotal += Math.max(0.0, balances[aid]);
      }
    }

    // 1. Growth & pre-retirement contributions
    for (const aid of Object.keys(balances)) {
      balances[aid] *= 1.0 + params.default_return_rate;
      if (age < params.retirement_age && aid in contribs) {
        const growthFactor = Math.pow(1.0 + contribGrowth[aid], yearIdx);
        balances[aid] += contribs[aid] * growthFactor;
      }
    }

    // 2. Widow's penalty context (activates strictly after spouse_death_age)
    const wp = getWidowsPenaltyContext(age, taxCfg);
    const yearTaxCfg: TaxConfiguration =
      wp.effectiveFilingStatus === taxCfg.filing_status
        ? taxCfg
        : { ...taxCfg, filing_status: wp.effectiveFilingStatus };

    // 3. Living expenses
    const [baseLivingExpenses, phaseLabel] = resolveAnnualLivingExpenses(
      age,
      params.retirement_age,
      params.annual_living_expenses,
      inflationFactor,
      activeState.cost_of_living_multiplier,
      spendingPhases
    );
    const livingExpenses = baseLivingExpenses * wp.survivorExpenseMultiplier;

    // 4. Fixed income streams (keep highest SS and apply pension survivor % in survivor years)
    const survivorSsIdx = wp.isSurvivorYear
      ? selectSurvivorSocialSecurityStreamIndex(effectiveStreams, age, inflationFactor)
      : -1;
    let ssIncome = 0.0;
    let pensionIncome = 0.0;
    for (let i = 0; i < effectiveStreams.length; i++) {
      const stream = effectiveStreams[i];
      if (stream.type === 'social_security') {
        if (survivorSsIdx !== -1 && i !== survivorSsIdx) {
          continue;
        }
        ssIncome += computeSocialSecurityBenefit(stream, age, inflationFactor);
      } else if (stream.type === 'pension' && age >= stream.start_age) {
        const yrs = age - stream.start_age;
        let annualPension = stream.monthly_benefit * 12.0 * Math.pow(1.0 + stream.cola_rate, yrs);
        if (wp.isSurvivorYear) {
          annualPension *= Math.min(1.0, Math.max(0.0, stream.survivor_benefit_pct ?? 0.5));
        }
        pensionIncome += annualPension;
      }
    }

    const guaranteedIncome = ssIncome + pensionIncome;

    // 4. Mandatory RMD & optional QCD
    const rmdRequired = calculateRmdAmount(
      age,
      priorDeferredTotal,
      taxCfg.birth_year,
      taxCfg.rmd_rules
    );
    const rmdWd = withdrawFromTreatment(balances, treatments, 'tax_deferred', rmdRequired);

    let qcdApplied = 0.0;
    if (qcdAmountCfg > 0 && age >= qcdStartAge && rmdWd > 0) {
      const qcdNominal = qcdAmountCfg * inflationFactor;
      qcdApplied = Math.min(rmdWd, qcdNominal);
    }

    const rmdSpendable = rmdWd - qcdApplied;
    const availableCash = guaranteedIncome + rmdSpendable;

    // 5. Withdrawals (fixed-point iteration)
    let taxableWd = 0.0;
    let extraDeferredWd = 0.0;
    let rothWd = 0.0;
    let shortfall = 0.0;
    let rothConversionAmt = 0.0;
    let taxInfo: AnnualTaxResult;

    if (age >= params.retirement_age) {
      let estTax = 0.0;
      const baseBalances = { ...balances };
      const baseTreatments = { ...treatments };
      let trialBal: Record<string, number> = { ...baseBalances };
      taxInfo = {
        federal_tax: 0,
        state_tax: 0,
        state_code: activeState.state_code,
        total_tax: 0,
        agi: 0,
        taxable_ss: 0,
        marginal_rate: 0,
      };

      for (let iter = 0; iter < 6; iter++) {
        trialBal = { ...baseBalances };
        const cashNeeded = Math.max(0.0, livingExpenses + estTax - availableCash);
        const [tWd, dWd, rWd, rem] = withdrawByStrategy(
          trialBal,
          baseTreatments,
          cashNeeded,
          eff.withdrawal_order
        );

        const ordinaryExSs = pensionIncome + rmdWd + dWd;
        const capGains = tWd * (taxCfg.taxable_account_gain_ratio ?? 0.5);
        taxInfo = calculateAnnualTaxes(
          calYear,
          age,
          inflationFactor,
          ordinaryExSs,
          ssIncome,
          capGains,
          qcdApplied,
          yearTaxCfg,
          params.base_calendar_year,
          params.inflation_rate
        );
        const newTax = taxInfo.total_tax;
        taxableWd = tWd;
        extraDeferredWd = dWd;
        rothWd = rWd;
        shortfall = rem;
        if (Math.abs(newTax - estTax) < 1.0) {
          break;
        }
        estTax = newTax;
      }
      balances = trialBal;

      // Reinvest surplus into taxable bucket
      const surplus = Math.max(0.0, availableCash - (livingExpenses + taxInfo.total_tax));
      if (surplus > 0) {
        depositToTreatment(balances, treatments, 'taxable', surplus, '_surplus_taxable');
      }

      // 6. Optional proactive Roth conversion (bracket-fill, std-deduction-fill, or IRMAA-capped)
      if (eff.roth_fill_mode !== 'none' && age < convEndAge) {
        const baseOrdinaryExSs = pensionIncome + rmdWd + extraDeferredWd;
        const netBaseOrdinary = Math.max(0.0, baseOrdinaryExSs - qcdApplied);
        let room = 0.0;

        if (eff.roth_fill_mode === 'std_deduction') {
          const stdDed = computeStandardDeduction(calYear, age, params.inflation_rate, yearTaxCfg);
          room = Math.max(0.0, stdDed - (netBaseOrdinary + taxInfo.taxable_ss));
        } else if (eff.roth_fill_mode === 'bracket') {
          const ceiling = eff.roth_conversion_ceiling ?? 0.22;
          if (ceiling > 0) {
            room = computeBracketConversionRoom(
              calYear,
              age,
              params.inflation_rate,
              netBaseOrdinary,
              taxInfo.taxable_ss,
              yearTaxCfg,
              ceiling
            );
          }
        } else if (eff.roth_fill_mode === 'irmaa_cap') {
          const ceiling = eff.roth_conversion_ceiling ?? 0.24;
          const bracketRoom = computeBracketConversionRoom(
            calYear,
            age,
            params.inflation_rate,
            netBaseOrdinary,
            taxInfo.taxable_ss,
            yearTaxCfg,
            ceiling
          );
          const irmaaCliff =
            getIrmaaTier1Threshold(
              calYear,
              yearTaxCfg.filing_status,
              params.inflation_rate,
              params.base_calendar_year
            ) - 500.0;
          const irmaaRoom = Math.max(0.0, irmaaCliff - taxInfo.agi);
          room = Math.min(bracketRoom, irmaaRoom);

          // Refine once to prevent SS tax-torpedo bump from pushing AGI past IRMAA cliff
          if (room > 0 && ssIncome > 0) {
            const capGains = taxableWd * (taxCfg.taxable_account_gain_ratio ?? 0.5);
            const probe = calculateAnnualTaxes(
              calYear,
              age,
              inflationFactor,
              baseOrdinaryExSs + room,
              ssIncome,
              capGains,
              qcdApplied,
              yearTaxCfg,
              params.base_calendar_year,
              params.inflation_rate
            );
            if (probe.agi > irmaaCliff) {
              room = Math.max(0.0, room - (probe.agi - irmaaCliff));
            }
          }
        }

        if (room > 0) {
          rothConversionAmt = withdrawFromTreatment(balances, treatments, 'tax_deferred', room);
          if (rothConversionAmt > 0) {
            depositToTreatment(
              balances,
              treatments,
              'tax_free',
              rothConversionAmt,
              '_roth_converted'
            );
            const prevTax = taxInfo.total_tax;
            const capGains = taxableWd * (taxCfg.taxable_account_gain_ratio ?? 0.5);
            taxInfo = calculateAnnualTaxes(
              calYear,
              age,
              inflationFactor,
              baseOrdinaryExSs + rothConversionAmt,
              ssIncome,
              capGains,
              qcdApplied,
              yearTaxCfg,
              params.base_calendar_year,
              params.inflation_rate
            );
            const deltaTax = Math.max(0.0, taxInfo.total_tax - prevTax);
            if (deltaTax > 0) {
              const taxOrder: readonly string[] =
                eff.conversion_tax_source === 'deferred_first'
                  ? ['tax_deferred', 'taxable', 'tax_free']
                  : ['taxable', 'tax_free', 'tax_deferred'];
              const [, , , remTax] = withdrawOrdered(balances, treatments, deltaTax, taxOrder);
              shortfall += remTax;
            }
          }
        }
      }
    } else {
      const ordinaryExSs = pensionIncome + rmdWd;
      taxInfo = calculateAnnualTaxes(
        calYear,
        age,
        inflationFactor,
        ordinaryExSs,
        ssIncome,
        0.0,
        qcdApplied,
        yearTaxCfg,
        params.base_calendar_year,
        params.inflation_rate
      );
    }

    if (shortfall > 1.0) {
      shortfallYears += 1;
    }

    const totalTax = taxInfo.total_tax;
    lifetimeTaxes += totalTax;

    const totalWithdrawals = rmdWd + taxableWd + extraDeferredWd + rothWd;

    const byTreatment: Record<string, number> = {
      taxable: 0.0,
      tax_deferred: 0.0,
      tax_free: 0.0,
    };
    for (const [aid, bal] of Object.entries(balances)) {
      const tType = treatments[aid];
      byTreatment[tType] = (byTreatment[tType] ?? 0.0) + Math.max(0.0, bal);
    }

    const totalPortfolio = Object.values(byTreatment).reduce((acc, v) => acc + v, 0.0);

    projections.push({
      year_index: yearIdx,
      calendar_year: calYear,
      age,
      inflation_factor: round6(inflationFactor),
      living_expenses: round2(livingExpenses),
      spending_phase: phaseLabel,
      gross_income: round2(guaranteedIncome),
      guaranteed_income: round2(guaranteedIncome),
      rmd_required: round2(rmdRequired),
      qcd_applied: round2(qcdApplied),
      roth_conversion: round2(rothConversionAmt),
      withdrawals: round2(totalWithdrawals),
      portfolio_withdrawal_gross: round2(totalWithdrawals),
      agi: round2(taxInfo.agi),
      taxable_ss: round2(taxInfo.taxable_ss),
      federal_tax: round2(taxInfo.federal_tax),
      state_tax: round2(taxInfo.state_tax),
      state_code: taxInfo.state_code,
      marginal_tax_rate: round4(taxInfo.marginal_rate),
      taxes_paid: round2(totalTax),
      shortfall: round2(shortfall),
      total_portfolio: round2(totalPortfolio),
      balances_by_treatment: Object.fromEntries(
        Object.entries(byTreatment).map(([k, v]) => [k, round2(v)])
      ),
      filing_status: wp.effectiveFilingStatus,
      is_survivor_year: wp.isSurvivorYear,
    });
  }

  const terminalPortfolio =
    projections.length > 0 ? projections[projections.length - 1].total_portfolio : 0.0;
  const roundedTaxes = round2(lifetimeTaxes);

  return {
    scenario_name: req.scenario_name,
    success: shortfallYears === 0,
    terminal_portfolio: round2(terminalPortfolio),
    lifetime_taxes: roundedTaxes,
    total_taxes_paid: roundedTaxes,
    shortfall_years: shortfallYears,
    projections,
  };
}
