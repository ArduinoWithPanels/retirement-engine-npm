import {
  DeterministicStrategyOverrides,
  RothFillMode,
  TaxStrategiesRequest,
  TaxStrategiesResponse,
  TaxStrategyResult,
  TaxStrategyYearlyPoint,
  WithdrawalOrder,
  round2,
  round4,
} from '../types.ts';
import { runDeterministicSimulation } from './deterministic.ts';
import { getIrmaaTier1Threshold, getRmdStartAge } from './taxes.ts';

interface StrategyDefinition {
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
  qcd_annual_override?: number | null;
  ss_claim_age_override?: number | null;
}

export function evaluateTaxStrategies(req: TaxStrategiesRequest): TaxStrategiesResponse {
  const baseSim = req.simulation;
  const rmdStartAge = getRmdStartAge(
    baseSim.tax_config.birth_year,
    baseSim.tax_config.rmd_rules
  );
  const convEndAge =
    req.conversion_end_age !== null && req.conversion_end_age !== undefined
      ? req.conversion_end_age
      : rmdStartAge;

  const qcdAmt = Math.max(0, Number(req.qcd_annual_amount ?? 10000));
  const hasSocialSecurity = baseSim.income_streams.some((s) => s.type === 'social_security');

  const definitions: StrategyDefinition[] = [
    {
      id: 'baseline',
      name: 'Conventional Order',
      category: 'baseline',
      short_tag: 'Baseline',
      description:
        'Spends Taxable brokerage first, then Tax-Deferred (401k/IRA), preserving Tax-Free (Roth) until last. No proactive Roth conversions.',
      best_for:
        'Simple administration and deferring ordinary taxes early in retirement while letting Roth compound untouched.',
      trade_offs:
        'Often creates a low-tax "valley" early on followed by large RMDs and sharp marginal bracket spikes later, increasing heir taxes.',
      withdrawal_order: 'taxable_first',
      roth_fill_mode: 'none',
      roth_conversion_ceiling: null,
    },
    {
      id: 'deferred_first',
      name: 'Tax-Deferred First',
      category: 'withdrawal_order',
      short_tag: 'Sequence',
      description:
        'Draws from Traditional IRA/401(k) accounts before Taxable brokerage to pare down pre-tax balances and preserve step-up basis on brokerage assets.',
      best_for:
        'Retirees with large pre-tax balances and appreciated taxable accounts who want smaller future RMDs and lower beneficiary taxes.',
      trade_offs:
        'Pulls ordinary income taxes forward into earlier retirement years and may trigger higher Social Security taxation sooner.',
      withdrawal_order: 'deferred_first',
      roth_fill_mode: 'none',
      roth_conversion_ceiling: null,
    },
    {
      id: 'pro_rata',
      name: 'Pro-Rata Blended',
      category: 'withdrawal_order',
      short_tag: 'Sequence',
      description:
        'Withdraws proportionally across Taxable, Tax-Deferred, and Tax-Free accounts based on each bucket’s share of total portfolio balance.',
      best_for:
        'Smoothing marginal tax rates across every year of retirement and avoiding sudden tax cliffs late in life.',
      trade_offs:
        'Spends down Roth assets earlier than optimal for pure tax-free compounding or legacy wealth maximization.',
      withdrawal_order: 'pro_rata',
      roth_fill_mode: 'none',
      roth_conversion_ceiling: null,
    },
    {
      id: 'std_deduction_fill',
      name: 'Fill Std. Deduction (0%)',
      category: 'roth_conversion',
      short_tag: '0% Roth',
      description:
        'Converts Traditional IRA/401(k) dollars up to any unused Standard Deduction (including the age 65+ extra deduction) each gap year.',
      best_for:
        'Retirees with low taxable income before Social Security/RMDs who want virtually tax-free Roth conversions without bracket creep.',
      trade_offs:
        'Moves relatively small dollar amounts per year, so it may only make a modest dent in very large pre-tax balances.',
      withdrawal_order: 'taxable_first',
      roth_fill_mode: 'std_deduction',
      roth_conversion_ceiling: null,
    },
    {
      id: 'roth_12',
      name: 'Bracket Fill: 12%',
      category: 'roth_conversion',
      short_tag: '12% Roth',
      description:
        'Conserves Roth while spending Taxable first, converting pre-tax dollars each year prior to RMD age to fill up the 12% federal ordinary bracket.',
      best_for:
        'Retirees who expect to land in the 22%+ bracket later due to RMDs, pensions, or surviving-spouse filing changes.',
      trade_offs:
        'Increases taxes during gap years and uses taxable liquidity to pay conversion taxes, reducing early brokerage cushion.',
      withdrawal_order: 'taxable_first',
      roth_fill_mode: 'bracket',
      roth_conversion_ceiling: 0.12,
    },
    {
      id: 'roth_22',
      name: 'Bracket Fill: 22%',
      category: 'roth_conversion',
      short_tag: '22% Roth',
      description:
        'Converts pre-tax dollars up to the top of the 22% federal ordinary bracket each gap year before RMDs begin.',
      best_for:
        'High-balance pre-tax savers or couples facing significant future RMDs or high-earning non-spouse heirs (24%+).',
      trade_offs:
        'Significant upfront tax bill; can push MAGI over Medicare IRMAA thresholds and reduce early-year net portfolio growth if conversion tax rate exceeds future rate.',
      withdrawal_order: 'taxable_first',
      roth_fill_mode: 'bracket',
      roth_conversion_ceiling: 0.22,
    },
    {
      id: 'roth_24',
      name: 'Bracket Fill: 24%',
      category: 'roth_conversion',
      short_tag: '24% Roth',
      description:
        'Aggressively converts pre-tax balances up to the top of the 24% federal bracket prior to RMD start age.',
      best_for:
        'Very large IRAs where future RMDs or heirs under the SECURE Act 10-year rule would otherwise face 32%+ tax rates.',
      trade_offs:
        'Heavy near-term tax drag and high likelihood of triggering Medicare IRMAA surcharges during conversion years.',
      withdrawal_order: 'taxable_first',
      roth_fill_mode: 'bracket',
      roth_conversion_ceiling: 0.24,
    },
    {
      id: 'irmaa_cap',
      name: 'IRMAA-Aware Roth Fill',
      category: 'advanced',
      short_tag: 'IRMAA Cap',
      description:
        'Fills ordinary tax brackets (up to 24%) with annual Roth conversions while capping MAGI just beneath the first Medicare IRMAA surcharge cliff (~$218k MFJ / $109k Single, 2026 est.).',
      best_for:
        'High-income retirees who want aggressive Roth conversion benefits without triggering extra Medicare Part B & D premium surcharges.',
      trade_offs:
        'Leaves some upper-bracket room unused when near the IRMAA threshold, and still relies on projected inflation indexing.',
      withdrawal_order: 'taxable_first',
      roth_fill_mode: 'irmaa_cap',
      roth_conversion_ceiling: 0.24,
    },
  ];

  if (qcdAmt > 0) {
    definitions.push({
      id: 'qcd_offset',
      name: `QCD RMD Offset ($${Math.round(qcdAmt / 1000)}k/yr)`,
      category: 'advanced',
      short_tag: 'QCD',
      description: `Directs up to $${qcdAmt.toLocaleString('en-US')}/yr (inflation-adjusted) from RMDs directly to qualified charities starting at age ${baseSim.tax_config.rmd_rules.qcd_start_age}, excluding those distributions from taxable AGI.`,
      best_for:
        'Charitably inclined retirees subject to RMDs who want to lower AGI, Social Security taxation, and IRMAA surcharges.',
      trade_offs:
        'Assumes you already intend to donate this amount annually—funds donated leave your personal net worth and estate.',
      withdrawal_order: 'taxable_first',
      roth_fill_mode: 'none',
      roth_conversion_ceiling: null,
      qcd_annual_override: qcdAmt,
    });
  }

  if (req.include_ss_delay && hasSocialSecurity) {
    definitions.push({
      id: 'ss_delay_70_roth',
      name: 'Delay SS to 70 + 22% Fill',
      category: 'advanced',
      short_tag: 'SS70 + Roth',
      description:
        'Delays Social Security claiming to age 70 to earn 8%/yr delayed credits while using the wider low-income gap window to fill the 22% bracket with Roth conversions.',
      best_for:
        'Longevity-focused households seeking maximum inflation-protected guaranteed income alongside smaller taxable RMDs.',
      trade_offs:
        'Requires heavier portfolio withdrawals between retirement and age 70, raising sequence-of-returns exposure if markets drop early.',
      withdrawal_order: 'taxable_first',
      roth_fill_mode: 'bracket',
      roth_conversion_ceiling: 0.22,
      ss_claim_age_override: 70,
    });
  }

  const requestedIds =
    Array.isArray(req.strategy_ids) && req.strategy_ids.length > 0
      ? new Set(req.strategy_ids)
      : null;

  const evalDefinitions = requestedIds
    ? definitions.filter((d) => d.id === 'baseline' || requestedIds.has(d.id))
    : definitions;

  const results: TaxStrategyResult[] = [];

  for (const def of evalDefinitions) {
    const overrides: DeterministicStrategyOverrides = {
      withdrawal_order: def.withdrawal_order,
      roth_fill_mode: def.roth_fill_mode,
      roth_conversion_ceiling: def.roth_conversion_ceiling,
      roth_conversion_end_age: convEndAge,
      qcd_annual_override:
        def.qcd_annual_override !== undefined
          ? def.qcd_annual_override
          : baseSim.tax_config.rmd_rules.annual_qcd_amount,
      ss_claim_age_override: def.ss_claim_age_override ?? null,
    };

    // Pass clean copy with empty strategy_options so each strategy runs cleanly isolated
    const cleanSim = {
      ...baseSim,
      strategy_options: {},
    };

    const simRes = runDeterministicSimulation(cleanSim, null, null, overrides);

    let fedTotal = 0;
    let stateTotal = 0;
    let cumTax = 0;
    let peakRmd = 0;
    let peakMarginal = 0;
    let totalGrossInflow = 0;
    let totalRothConv = 0;
    let totalQcd = 0;
    let irmaaHitYears = 0;

    const trajectory: TaxStrategyYearlyPoint[] = simRes.projections.map((p) => {
      fedTotal += p.federal_tax;
      stateTotal += p.state_tax;
      cumTax += p.taxes_paid;
      if (p.rmd_required > peakRmd) peakRmd = p.rmd_required;
      if (p.marginal_tax_rate > peakMarginal) peakMarginal = p.marginal_tax_rate;
      totalGrossInflow += Math.max(0, p.agi);
      totalRothConv += p.roth_conversion;
      totalQcd += p.qcd_applied;

      // Medicare IRMAA uses 2-year lookback starting at age 63
      if (p.age >= 63) {
        const cliff = getIrmaaTier1Threshold(
          p.calendar_year,
          p.filing_status ?? baseSim.tax_config.filing_status,
          baseSim.parameters.inflation_rate,
          baseSim.parameters.base_calendar_year
        );
        if (p.agi >= cliff) {
          irmaaHitYears += 1;
        }
      }

      return {
        age: p.age,
        calendar_year: p.calendar_year,
        total_tax: round2(p.taxes_paid),
        cumulative_tax: round2(cumTax),
        rmd_required: round2(p.rmd_required),
        roth_conversion: round2(p.roth_conversion),
        marginal_tax_rate: round4(p.marginal_tax_rate),
        agi: round2(p.agi),
        total_portfolio: round2(p.total_portfolio),
        balances_by_treatment: { ...p.balances_by_treatment },
      };
    });

    const finalBuckets =
      simRes.projections.length > 0
        ? simRes.projections[simRes.projections.length - 1].balances_by_treatment
        : { taxable: 0, tax_deferred: 0, tax_free: 0 };

    const rothVal = finalBuckets.tax_free ?? 0;
    const taxableVal = finalBuckets.taxable ?? 0;
    const deferredVal = finalBuckets.tax_deferred ?? 0;
    const heirTaxes = deferredVal * req.heir_marginal_tax_rate;
    const netHeirWealth = rothVal + taxableVal + (deferredVal - heirTaxes);
    const combinedTaxes = simRes.lifetime_taxes + heirTaxes;
    const avgEffectiveTaxRate =
      totalGrossInflow > 0 ? simRes.lifetime_taxes / totalGrossInflow : 0;

    results.push({
      id: def.id,
      name: def.name,
      category: def.category,
      short_tag: def.short_tag,
      description: def.description,
      best_for: def.best_for,
      trade_offs: def.trade_offs,
      withdrawal_order: def.withdrawal_order,
      roth_fill_mode: def.roth_fill_mode,
      roth_conversion_ceiling: def.roth_conversion_ceiling,
      qcd_annual_applied: def.qcd_annual_override ?? baseSim.tax_config.rmd_rules.annual_qcd_amount,
      ss_claim_age_override: def.ss_claim_age_override ?? null,
      success: simRes.success,
      shortfall_years: simRes.shortfall_years,
      lifetime_federal_taxes: round2(fedTotal),
      lifetime_state_taxes: round2(stateTotal),
      lifetime_owner_taxes: round2(simRes.lifetime_taxes),
      estimated_heir_taxes: round2(heirTaxes),
      combined_lifetime_taxes: round2(combinedTaxes),
      terminal_portfolio: round2(simRes.terminal_portfolio),
      terminal_after_tax_heir_wealth: round2(netHeirWealth),
      net_heir_wealth_delta_vs_baseline: 0,
      combined_tax_delta_vs_baseline: 0,
      peak_annual_rmd: round2(peakRmd),
      peak_marginal_bracket: round4(peakMarginal),
      avg_effective_tax_rate: round4(avgEffectiveTaxRate),
      total_roth_converted: round2(totalRothConv),
      total_qcd_donated: round2(totalQcd),
      irmaa_hit_years: irmaaHitYears,
      terminal_by_treatment: {
        taxable: round2(taxableVal),
        tax_deferred: round2(deferredVal),
        tax_free: round2(rothVal),
      },
      trajectory,
    });
  }

  const baseline = results.find((r) => r.id === 'baseline') ?? results[0];
  for (const r of results) {
    r.net_heir_wealth_delta_vs_baseline = round2(
      r.terminal_after_tax_heir_wealth - baseline.terminal_after_tax_heir_wealth
    );
    r.combined_tax_delta_vs_baseline = round2(
      r.combined_lifetime_taxes - baseline.combined_lifetime_taxes
    );
  }

  const visibleResults = requestedIds
    ? results.filter((r) => requestedIds.has(r.id) || (requestedIds.size === 0 && r.id === 'baseline'))
    : results;
  const finalResults = visibleResults.length > 0 ? visibleResults : results;

  // Pick winners among non-shortfall strategies first (fallback to all if all shortfall)
  const viable = finalResults.filter((r) => r.success);
  const pool = viable.length > 0 ? viable : finalResults;

  const bestHeirWealth = pool.reduce((best, r) =>
    r.terminal_after_tax_heir_wealth > best.terminal_after_tax_heir_wealth ? r : best
  );
  const lowestOwnerTax = pool.reduce((best, r) =>
    r.lifetime_owner_taxes < best.lifetime_owner_taxes ? r : best
  );
  const lowestCombinedTax = pool.reduce((best, r) =>
    r.combined_lifetime_taxes < best.combined_lifetime_taxes ? r : best
  );
  const lowestPeakRmd = pool.reduce((best, r) =>
    r.peak_annual_rmd < best.peak_annual_rmd ? r : best
  );

  return {
    baseline_id: baseline.id,
    best_heir_wealth_id: bestHeirWealth.id,
    lowest_owner_tax_id: lowestOwnerTax.id,
    lowest_combined_tax_id: lowestCombinedTax.id,
    lowest_peak_rmd_id: lowestPeakRmd.id,
    rmd_start_age: rmdStartAge,
    conversion_end_age_used: convEndAge,
    heir_marginal_tax_rate: req.heir_marginal_tax_rate,
    strategies: finalResults,
  };
}
