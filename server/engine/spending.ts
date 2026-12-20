import { PhaseConfig, RetirementSpendingPhases } from '../types.ts';

export function resolveAnnualLivingExpenses(
  age: number,
  retirementAge: number,
  baseAnnualExpenses: number,
  inflationFactor: number,
  colMultiplier: number,
  phases: RetirementSpendingPhases
): [number, string] {
  if (age < retirementAge) {
    return [0.0, 'pre_retirement'];
  }

  if (!phases.enabled) {
    return [baseAnnualExpenses * inflationFactor * colMultiplier, 'flat_baseline'];
  }

  let activePhase: PhaseConfig | null = null;
  let phaseLabel = 'flat_baseline';

  const orderedPhases: Array<[string, PhaseConfig]> = [
    ['go_go', phases.go_go],
    ['slow_go', phases.slow_go],
    ['no_go', phases.no_go],
  ];

  for (const [label, cfg] of orderedPhases) {
    if (cfg.enabled && cfg.start_age <= age && age <= cfg.end_age) {
      activePhase = cfg;
      phaseLabel = label;
      break;
    }
  }

  if (activePhase === null) {
    return [baseAnnualExpenses * inflationFactor * colMultiplier, 'unassigned_phase'];
  }

  const realCoreSpend =
    activePhase.annual_budget_override !== null && activePhase.annual_budget_override !== undefined
      ? activePhase.annual_budget_override
      : baseAnnualExpenses * activePhase.spending_multiplier;

  const yearsInPhase = Math.max(0, age - activePhase.start_age);
  const driftFactor = Math.pow(1.0 + activePhase.real_annual_drift, yearsInPhase);

  const totalRealSpend = realCoreSpend * driftFactor + activePhase.healthcare_buffer_annual;
  const nominalSpend = totalRealSpend * inflationFactor * colMultiplier;

  return [nominalSpend, phaseLabel];
}
