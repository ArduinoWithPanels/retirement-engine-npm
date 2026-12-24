import express, { Request, Response } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import {
  AnalysisFocus,
  MaxIncomeObjective,
  SimulationRequest,
  defaultRMDRules,
  defaultSpendingPhases,
  normalizeMonteCarloSettings,
  normalizeSimulationRequest,
} from './server/types.ts';
import { getDefault2026Schedule } from './server/engine/taxes.ts';
import { runDeterministicSimulation } from './server/engine/deterministic.ts';
import { runMonteCarloSimulation } from './server/engine/montecarlo.ts';
import { optimizeMaxIncome, optimizeRothConversions } from './server/engine/optimizer.ts';
import { generateAiPrompt } from './server/engine/export.ts';
import { evaluateTaxStrategies } from './server/engine/taxStrategies.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT ?? 3000);
const HOST = '0.0.0.0';

function getTemplateScenario(): SimulationRequest {
  return {
    schema_version: '1.1',
    scenario_name: 'Sample Retirement Scenario',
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
    accounts: [
      {
        id: 'acct_401k',
        name: 'Traditional 401(k)',
        tax_treatment: 'tax_deferred',
        balance: 450000,
        annual_contribution: 23000,
        contribution_growth_rate: 0.0,
      },
      {
        id: 'acct_roth',
        name: 'Roth IRA',
        tax_treatment: 'tax_free',
        balance: 120000,
        annual_contribution: 7000,
        contribution_growth_rate: 0.0,
      },
      {
        id: 'acct_taxable',
        name: 'Brokerage Account',
        tax_treatment: 'taxable',
        balance: 150000,
        annual_contribution: 6000,
        contribution_growth_rate: 0.0,
      },
    ],
    income_streams: [
      {
        type: 'social_security',
        name: 'Primary Social Security',
        pia_monthly: 2800,
        full_retirement_age: 67.0,
        claim_age: 67,
        cola_adjusted: true,
      },
      {
        type: 'pension',
        name: 'Employer Pension',
        monthly_benefit: 1800,
        start_age: 63,
        cola_rate: 0.02,
        survivor_benefit_pct: 0.5,
      },
    ],
    tax_config: {
      filing_status: 'married_filing_jointly',
      birth_year: 1976,
      spouse_birth_year: null,
      switch_to_single_on_spouse_death: true,
      widows_penalty_enabled: false,
      spouse_death_age: 80,
      survivor_expense_multiplier: 0.8,
      ss_taxation_mode: 'current_law',
      taxable_account_gain_ratio: 0.5,
      rmd_rules: defaultRMDRules(),
      state_schedules: [],
      tax_schedules: [getDefault2026Schedule()],
    },
    strategy_options: {},
  };
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '5mb' }));

  // Basic CORS matching original FastAPI middleware
  app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  // API v1 Routes
  app.get('/api/v1/health', (_req: Request, res: Response) => {
    res.json({ status: 'ok', engine_version: '0.3.0' });
  });

  app.get('/api/v1/scenarios/template', (_req: Request, res: Response) => {
    res.json(getTemplateScenario());
  });

  app.post('/api/v1/simulate/deterministic', (req: Request, res: Response) => {
    try {
      const simReq = normalizeSimulationRequest(req.body);
      res.json(runDeterministicSimulation(simReq));
    } catch (err: any) {
      res.status(400).json({ error: err?.message ?? 'Invalid deterministic simulation request.' });
    }
  });

  app.post('/api/v1/simulate/montecarlo', (req: Request, res: Response) => {
    try {
      const simulation = normalizeSimulationRequest(req.body?.simulation);
      const mc_settings = normalizeMonteCarloSettings(req.body?.mc_settings);
      res.json(runMonteCarloSimulation({ simulation, mc_settings }));
    } catch (err: any) {
      res.status(400).json({ error: err?.message ?? 'Invalid Monte Carlo simulation request.' });
    }
  });

  app.post('/api/v1/optimize/max-income', (req: Request, res: Response) => {
    try {
      const body = req.body ?? {};
      const simulation = normalizeSimulationRequest(body.simulation);
      const mc_settings = normalizeMonteCarloSettings(body.mc_settings);
      const objective: MaxIncomeObjective =
        body.objective === 'avoid_ruin' ? 'avoid_ruin' : 'preserve_principal';
      const target_confidence = Math.min(0.99, Math.max(0.5, Number(body.target_confidence ?? 0.9)));
      const min_annual_spending = Math.max(0, Number(body.min_annual_spending ?? 30000));
      const max_annual_spending = Math.max(1, Number(body.max_annual_spending ?? 400000));
      const scale_phase_overrides =
        body.scale_phase_overrides === undefined ? true : Boolean(body.scale_phase_overrides);

      res.json(
        optimizeMaxIncome({
          simulation,
          mc_settings,
          objective,
          target_confidence,
          min_annual_spending,
          max_annual_spending,
          scale_phase_overrides,
        })
      );
    } catch (err: any) {
      res.status(400).json({ error: err?.message ?? 'Invalid max-income optimization request.' });
    }
  });

  app.post('/api/v1/optimize/roth-conversions', (req: Request, res: Response) => {
    try {
      const body = req.body ?? {};
      const simulation = normalizeSimulationRequest(body.simulation);
      const heir_marginal_tax_rate = Math.min(
        0.5,
        Math.max(0, Number(body.heir_marginal_tax_rate ?? 0.24))
      );
      const heir_cap_gains_rate = Math.min(
        0.3,
        Math.max(0, Number(body.heir_cap_gains_rate ?? 0.15))
      );
      const candidate_bracket_ceilings: number[] = Array.isArray(body.candidate_bracket_ceilings)
        ? body.candidate_bracket_ceilings.map(Number).filter(Number.isFinite)
        : [0.12, 0.22, 0.24, 0.32];
      const conversion_end_age =
        body.conversion_end_age === null || body.conversion_end_age === undefined
          ? null
          : Number(body.conversion_end_age);

      res.json(
        optimizeRothConversions({
          simulation,
          heir_marginal_tax_rate,
          heir_cap_gains_rate,
          candidate_bracket_ceilings,
          conversion_end_age,
        })
      );
    } catch (err: any) {
      res
        .status(400)
        .json({ error: err?.message ?? 'Invalid Roth conversion optimization request.' });
    }
  });

  app.post('/api/v1/optimize/tax-strategies', (req: Request, res: Response) => {
    try {
      const body = req.body ?? {};
      const simulation = normalizeSimulationRequest(body.simulation);
      const heir_marginal_tax_rate = Math.min(
        0.5,
        Math.max(0, Number(body.heir_marginal_tax_rate ?? 0.24))
      );
      const conversion_end_age =
        body.conversion_end_age === null ||
        body.conversion_end_age === undefined ||
        body.conversion_end_age === ''
          ? null
          : Number(body.conversion_end_age);
      const qcd_annual_amount = Math.max(0, Number(body.qcd_annual_amount ?? 10000));
      const include_ss_delay =
        body.include_ss_delay === undefined ? true : Boolean(body.include_ss_delay);
      const strategy_ids = Array.isArray(body.strategy_ids)
        ? body.strategy_ids.map(String).filter(Boolean)
        : undefined;

      res.json(
        evaluateTaxStrategies({
          simulation,
          heir_marginal_tax_rate,
          conversion_end_age,
          qcd_annual_amount,
          include_ss_delay,
          strategy_ids,
        })
      );
    } catch (err: any) {
      res.status(400).json({ error: err?.message ?? 'Invalid tax strategies request.' });
    }
  });

  app.post('/api/v1/export/ai-prompt', (req: Request, res: Response) => {
    try {
      const body = req.body ?? {};
      const simulation = normalizeSimulationRequest(body.simulation);
      const validFocuses: AnalysisFocus[] = [
        'general_audit',
        'roth_conversion',
        'ss_claiming',
        'legacy_tax',
      ];
      const focus: AnalysisFocus = validFocuses.includes(body.focus)
        ? body.focus
        : 'general_audit';
      const anonymize_labels =
        body.anonymize_labels === undefined ? true : Boolean(body.anonymize_labels);
      const custom_user_question =
        typeof body.custom_user_question === 'string' ? body.custom_user_question : null;

      res.json(
        generateAiPrompt({
          simulation,
          focus,
          anonymize_labels,
          custom_user_question,
        })
      );
    } catch (err: any) {
      res.status(400).json({ error: err?.message ?? 'Invalid AI prompt export request.' });
    }
  });

  // Frontend middleware (Vite in dev, static dist in prod)
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, HOST, () => {
    console.log(`Retirement Modeler running on http://${HOST}:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
