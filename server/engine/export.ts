import { AnalysisFocus, PromptExportRequest, PromptExportResponse } from '../types.ts';
import { runDeterministicSimulation } from './deterministic.ts';
import { getRmdStartAge } from './taxes.ts';

const FOCUS_INSTRUCTIONS: Record<AnalysisFocus, string> = {
  general_audit:
    '1. Identify the top 3 vulnerabilities or hidden risks in this cash-flow projection.\n' +
    '2. Evaluate the withdrawal sequencing (Taxable -> Tax-Deferred -> Tax-Free) for tax efficiency.\n' +
    '3. Suggest 2 concrete parameter adjustments I should test next in my simulator.',
  roth_conversion:
    "1. Identify low-income 'gap years' between retirement and RMD start age.\n" +
    '2. Recommend a target marginal tax bracket ceiling for annual Roth conversions to reduce future RMDs.\n' +
    "3. Highlight any potential IRMAA Medicare surcharge cliffs or Social Security 'tax torpedo' interactions.",
  ss_claiming:
    '1. Analyze the trade-offs of my current Social Security claiming age(s) relative to portfolio drawdown.\n' +
    '2. Evaluate how delaying benefits impacts sequence-of-returns risk in early retirement.\n' +
    '3. Assess survivor benefit implications if applicable.',
  legacy_tax:
    '1. Evaluate the terminal asset mix (Tax-Deferred vs. Roth vs. Taxable) from a beneficiary tax perspective.\n' +
    '2. Explain how the SECURE Act 10-year distribution rule would impact non-spouse heirs inheriting the Tax-Deferred balance.\n' +
    '3. Propose strategies to maximize after-tax wealth transferred to heirs.',
};

function fmtUsd(val: number): string {
  return '$' + Math.round(val).toLocaleString('en-US');
}

function fmtPct(val: number, decimals = 1): string {
  return (val * 100).toFixed(decimals) + '%';
}

export function generateAiPrompt(req: PromptExportRequest): PromptExportResponse {
  const sim = req.simulation;
  const result = runDeterministicSimulation(sim);
  const p = sim.parameters;
  const rmdAge = getRmdStartAge(sim.tax_config.birth_year, sim.tax_config.rmd_rules);

  const firstRmdRow = result.projections.find((r) => r.rmd_required > 0);
  const firstRmdStr = firstRmdRow
    ? `${fmtUsd(firstRmdRow.rmd_required)} at age ${firstRmdRow.age}`
    : 'None triggered';

  const peakMarginal = result.projections.reduce(
    (max, r) => (r.marginal_tax_rate > max ? r.marginal_tax_rate : max),
    0.0
  );

  const acctLines = sim.accounts.map((acct, i) => {
    const idx = i + 1;
    const label = req.anonymize_labels
      ? `Account ${idx} (${acct.tax_treatment})`
      : `${acct.name} (${acct.tax_treatment})`;
    return `- ${label}: ${fmtUsd(acct.balance)} balance, ${fmtUsd(acct.annual_contribution)}/yr contribution`;
  });

  const streamLines = sim.income_streams.map((s, i) => {
    const idx = i + 1;
    const name = req.anonymize_labels ? `Stream ${idx} (${s.type})` : `${s.name} (${s.type})`;
    if (s.type === 'social_security') {
      const colaStr = s.cola_adjusted ? 'True' : 'False';
      return `- ${name}: PIA ${fmtUsd(s.pia_monthly)}/mo, claiming age ${s.claim_age} (COLA: ${colaStr})`;
    }
    if (s.type === 'pension') {
      return `- ${name}: ${fmtUsd(s.monthly_benefit)}/mo starting age ${s.start_age} (COLA: ${fmtPct(s.cola_rate, 1)}, Survivor: ${fmtPct(s.survivor_benefit_pct ?? 0.5, 0)})`;
    }
    return `- ${name}: configured stream`;
  });

  let spendingSummary = `- Target Retirement Spending: ${fmtUsd(p.annual_living_expenses)}/yr (today's dollars)`;
  if (p.spending_phases.enabled) {
    const sp = p.spending_phases;
    const phaseParts: string[] = [];
    const pairs: Array<[string, typeof sp.go_go]> = [
      ['Go-Go', sp.go_go],
      ['Slow-Go', sp.slow_go],
      ['No-Go', sp.no_go],
    ];
    for (const [label, cfg] of pairs) {
      if (cfg.enabled) {
        const baseStr =
          cfg.annual_budget_override !== null && cfg.annual_budget_override !== undefined
            ? `${fmtUsd(cfg.annual_budget_override)}/yr`
            : `${cfg.spending_multiplier.toFixed(2)}x base`;
        phaseParts.push(
          `  - ${label} (Ages ${cfg.start_age}-${cfg.end_age}): ${baseStr}, drift ${fmtPct(cfg.real_annual_drift, 1)}/yr, +${fmtUsd(cfg.healthcare_buffer_annual)}/yr healthcare`
        );
      }
    }
    if (phaseParts.length > 0) {
      spendingSummary += '\n- Spending Phases (Enabled):\n' + phaseParts.join('\n');
    }
  }

  const tc = sim.tax_config;
  const spouseDeathAge =
    tc.widows_penalty_enabled === true &&
    tc.filing_status === 'married_filing_jointly' &&
    tc.spouse_death_age !== null &&
    tc.spouse_death_age !== undefined
      ? tc.spouse_death_age
      : null;
  const wpActive = spouseDeathAge !== null;

  const wpSummaryLine = wpActive
    ? `\n- Widow's Penalty: ENABLED (Spouse death at primary age ${spouseDeathAge}; age ${spouseDeathAge + 1}+ switches ${
        tc.switch_to_single_on_spouse_death ? 'MFJ → Single' : 'stays MFJ'
      }, keeps higher SS check, applies pension survivor %, ${fmtPct(tc.survivor_expense_multiplier ?? 0.8, 0)} spending)`
    : '';

  const milestoneRows = [
    wpActive
      ? 'Age | Filing | Phase | Living Exp | Guaranteed Inc | RMD | Gross W/D | AGI | Taxes | Ending Portfolio'
      : 'Age | Phase | Living Exp | Guaranteed Inc | RMD | Gross W/D | AGI | Taxes | Ending Portfolio',
  ];
  for (const row of result.projections) {
    if (
      row.age === p.current_age ||
      row.age === p.retirement_age ||
      row.age === rmdAge ||
      row.age === p.end_age ||
      (wpActive && (row.age === spouseDeathAge || row.age === spouseDeathAge + 1)) ||
      row.age % 5 === 0
    ) {
      if (wpActive) {
        const fsShort = row.filing_status === 'married_filing_jointly' ? 'MFJ' : row.filing_status === 'single' ? 'Single' : 'HoH';
        milestoneRows.push(
          `${row.age} | ${fsShort} | ${row.spending_phase} | ${fmtUsd(row.living_expenses)} | ${fmtUsd(row.guaranteed_income)} | ` +
            `${fmtUsd(row.rmd_required)} | ${fmtUsd(row.portfolio_withdrawal_gross)} | ` +
            `${fmtUsd(row.agi)} | ${fmtUsd(row.taxes_paid)} | ${fmtUsd(row.total_portfolio)}`
        );
      } else {
        milestoneRows.push(
          `${row.age} | ${row.spending_phase} | ${fmtUsd(row.living_expenses)} | ${fmtUsd(row.guaranteed_income)} | ` +
            `${fmtUsd(row.rmd_required)} | ${fmtUsd(row.portfolio_withdrawal_gross)} | ` +
            `${fmtUsd(row.agi)} | ${fmtUsd(row.taxes_paid)} | ${fmtUsd(row.total_portfolio)}`
        );
      }
    }
  }

  const extraQ = req.custom_user_question?.trim()
    ? `\nAdditional Specific Question:\n${req.custom_user_question.trim()}\n`
    : '';

  const statusStr = result.success
    ? 'SUCCEEDED (No Shortfall)'
    : `SHORTFALL DETECTED (${result.shortfall_years} years)`;

  const opts = sim.strategy_options ?? {};
  const strategyParts: string[] = [];
  if (opts.active_strategy_name) {
    strategyParts.push(String(opts.active_strategy_name));
  }
  if (opts.withdrawal_order && opts.withdrawal_order !== 'taxable_first') {
    strategyParts.push(`withdrawal order: ${opts.withdrawal_order}`);
  }
  if (opts.roth_fill_mode === 'std_deduction') {
    strategyParts.push('0% std-deduction Roth conversions');
  } else if (opts.roth_fill_mode === 'irmaa_cap') {
    strategyParts.push('IRMAA-capped Roth conversions');
  } else if (opts.roth_fill_mode === 'bracket' && typeof opts.roth_conversion_ceiling === 'number') {
    strategyParts.push(`bracket-fill Roth conversions up to ${fmtPct(opts.roth_conversion_ceiling, 0)}`);
  }
  const strategyLine =
    strategyParts.length > 0 ? `\n- Active Tax Strategy: ${strategyParts.join(' | ')}` : '';

  const focusKey: AnalysisFocus = req.focus in FOCUS_INSTRUCTIONS ? req.focus : 'general_audit';

  const prompt = `Act as an objective, fee-only Certified Financial Planner (CFP) and retirement tax strategist. Analyze the following retirement cash-flow simulation using the exact numbers computed below.

### 1. Core Assumptions & Tax Profile
- Current Age: ${p.current_age} | Target Retirement Age: ${p.retirement_age} | Plan End Age: ${p.end_age} (Start Year: ${p.base_calendar_year})
- Filing Status: ${sim.tax_config.filing_status} | RMD Start Age: ${rmdAge}${wpSummaryLine}
${spendingSummary}
- Assumed Inflation: ${fmtPct(p.inflation_rate, 2)} | Default Nominal Return: ${fmtPct(p.default_return_rate, 2)}${strategyLine}

### 2. Accounts
${acctLines.length > 0 ? acctLines.join('\n') : '- None configured'}

### 3. Income Streams
${streamLines.length > 0 ? streamLines.join('\n') : '- None configured'}

### 4. Simulation Outcomes & Tax Telemetry
- Plan Status: ${statusStr}
- Projected Terminal Portfolio (Age ${p.end_age}): ${fmtUsd(result.terminal_portfolio)} (nominal)
- Cumulative Lifetime Taxes Paid: ${fmtUsd(result.lifetime_taxes)}
- First RMD Triggered: ${firstRmdStr}
- Peak Marginal Federal Bracket Hit: ${fmtPct(peakMarginal, 1)}

Milestone Projection Table:
${milestoneRows.join('\n')}

### 5. Requested Analysis
${FOCUS_INSTRUCTIONS[focusKey]}
${extraQ}`;

  return {
    prompt_text: prompt,
    estimated_tokens: Math.floor(prompt.trim().split(/\s+/).length * 1.3),
  };
}
