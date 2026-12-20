import {
  MaxIncomeObjective,
  MaxIncomeRequest,
  MaxIncomeResponse,
  MonteCarloResponse,
  RothConversionRequest,
  RothConversionResponse,
  RothStrategyEvaluation,
  SimulationRequest,
  round2,
  round4,
} from '../types.ts';
import { runDeterministicSimulation } from './deterministic.ts';
import { runMonteCarloSimulation } from './montecarlo.ts';
import { getRmdStartAge } from './taxes.ts';

function cloneJson<T>(val: T): T {
  return JSON.parse(JSON.stringify(val));
}

function metricForObjective(mcRes: MonteCarloResponse, objective: MaxIncomeObjective): number {
  if (objective === 'avoid_ruin') {
    return mcRes.probability_of_success;
  }
  return mcRes.principal_preservation_rate;
}

function applyCandidateSpending(
  sim: SimulationRequest,
  candidateSpend: number,
  baseSpend: number,
  scaleOverrides: boolean
): void {
  sim.parameters.annual_living_expenses = candidateSpend;
  if (scaleOverrides && baseSpend > 0 && sim.parameters.spending_phases.enabled) {
    const scale = candidateSpend / baseSpend;
    const sp = sim.parameters.spending_phases;
    for (const phase of [sp.go_go, sp.slow_go, sp.no_go]) {
      if (phase.annual_budget_override !== null && phase.annual_budget_override !== undefined) {
        phase.annual_budget_override = phase.annual_budget_override * scale;
      }
    }
  }
}

export function optimizeMaxIncome(req: MaxIncomeRequest): MaxIncomeResponse {
  let low = req.min_annual_spending;
  let high = req.max_annual_spending;
  if (high < low) {
    [low, high] = [high, low];
  }

  const baseSpend = req.simulation.parameters.annual_living_expenses;
  let bestSpend = low;
  let bestConf = 0.0;
  let bestPos = 0.0;
  let bestPpr = 0.0;
  let bestMedianTerminal = 0.0;
  let foundFeasible = false;
  let iterations = 0;

  const fixedMc = cloneJson(req.mc_settings);
  if (fixedMc.random_seed === null || fixedMc.random_seed === undefined) {
    fixedMc.random_seed = 42;
  }

  for (let i = 0; i < 12; i++) {
    iterations += 1;
    const mid = (low + high) / 2.0;

    const candidateSim = cloneJson(req.simulation);
    applyCandidateSpending(candidateSim, mid, baseSpend, req.scale_phase_overrides);

    const mcRes = runMonteCarloSimulation({
      simulation: candidateSim,
      mc_settings: fixedMc,
    });
    const metric = metricForObjective(mcRes, req.objective);

    if (metric >= req.target_confidence) {
      foundFeasible = true;
      bestSpend = mid;
      bestConf = metric;
      bestPos = mcRes.probability_of_success;
      bestPpr = mcRes.principal_preservation_rate;
      bestMedianTerminal = mcRes.median_terminal_portfolio;
      low = mid;
    } else {
      high = mid;
    }

    if (high - low < 250.0) {
      break;
    }
  }

  if (!foundFeasible) {
    const floorSim = cloneJson(req.simulation);
    applyCandidateSpending(floorSim, req.min_annual_spending, baseSpend, req.scale_phase_overrides);
    const floorMc = runMonteCarloSimulation({
      simulation: floorSim,
      mc_settings: fixedMc,
    });
    bestSpend = req.min_annual_spending;
    bestConf = metricForObjective(floorMc, req.objective);
    bestPos = floorMc.probability_of_success;
    bestPpr = floorMc.principal_preservation_rate;
    bestMedianTerminal = floorMc.median_terminal_portfolio;
  }

  return {
    objective: req.objective,
    optimal_annual_spending: round2(bestSpend),
    achieved_confidence: round4(bestConf),
    probability_of_success: round4(bestPos),
    principal_preservation_rate: round4(bestPpr),
    median_terminal_portfolio: round2(bestMedianTerminal),
    iterations_run: iterations,
  };
}

function evaluateHeirAfterTaxWealth(
  terminalByTreatment: Record<string, number>,
  heirMarginalRate: number
): [number, number] {
  const rothVal = terminalByTreatment.tax_free ?? 0.0;
  const taxableVal = terminalByTreatment.taxable ?? 0.0;
  const deferredVal = terminalByTreatment.tax_deferred ?? 0.0;

  const heirTax = deferredVal * heirMarginalRate;
  const netHeirWealth = rothVal + taxableVal + (deferredVal - heirTax);
  return [netHeirWealth, heirTax];
}

export function optimizeRothConversions(req: RothConversionRequest): RothConversionResponse {
  const baseSim = req.simulation;
  const rmdAge = getRmdStartAge(baseSim.tax_config.birth_year, baseSim.tax_config.rmd_rules);
  const stopConvAge =
    req.conversion_end_age !== null && req.conversion_end_age !== undefined
      ? req.conversion_end_age
      : rmdAge;

  const baselineRes = runDeterministicSimulation(baseSim);
  const baseFinalBuckets =
    baselineRes.projections.length > 0
      ? baselineRes.projections[baselineRes.projections.length - 1].balances_by_treatment
      : {};
  const [baseHeirNet, baseHeirTax] = evaluateHeirAfterTaxWealth(
    baseFinalBuckets,
    req.heir_marginal_tax_rate
  );

  const evaluations: RothStrategyEvaluation[] = [
    {
      target_bracket_ceiling: 0.0,
      lifetime_owner_taxes: round2(baselineRes.lifetime_taxes),
      estimated_heir_taxes: round2(baseHeirTax),
      combined_lifetime_taxes: round2(baselineRes.lifetime_taxes + baseHeirTax),
      terminal_after_tax_heir_wealth: round2(baseHeirNet),
    },
  ];

  for (const bracketRate of req.candidate_bracket_ceilings) {
    const convRes = runDeterministicSimulation(baseSim, bracketRate, stopConvAge);
    const finalBuckets =
      convRes.projections.length > 0
        ? convRes.projections[convRes.projections.length - 1].balances_by_treatment
        : {};
    const [heirNet, heirTax] = evaluateHeirAfterTaxWealth(
      finalBuckets,
      req.heir_marginal_tax_rate
    );
    const totalOwnerTax = convRes.lifetime_taxes;

    evaluations.push({
      target_bracket_ceiling: bracketRate,
      lifetime_owner_taxes: round2(totalOwnerTax),
      estimated_heir_taxes: round2(heirTax),
      combined_lifetime_taxes: round2(totalOwnerTax + heirTax),
      terminal_after_tax_heir_wealth: round2(heirNet),
    });
  }

  let bestEval = evaluations[0];
  for (const ev of evaluations) {
    if (ev.terminal_after_tax_heir_wealth > bestEval.terminal_after_tax_heir_wealth) {
      bestEval = ev;
    }
  }

  return {
    recommended_bracket_ceiling: bestEval.target_bracket_ceiling,
    net_heir_wealth_gain_vs_baseline: round2(
      bestEval.terminal_after_tax_heir_wealth - baseHeirNet
    ),
    evaluations,
  };
}
