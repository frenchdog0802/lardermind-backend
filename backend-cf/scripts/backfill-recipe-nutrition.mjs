#!/usr/bin/env node
// One-off, idempotent backfill of per-serving nutrition estimates for migration 0019.
// STAGING / LOCAL ONLY. There is deliberately no production mode: the script refuses it.
//
//   node scripts/backfill-recipe-nutrition.mjs --env staging [--limit 10]            # DRY RUN (default)
//   node scripts/backfill-recipe-nutrition.mjs --env staging --apply [--limit 10]    # estimate + write
//   node scripts/backfill-recipe-nutrition.mjs --local [--db lardermind] [--apply]
//
// Apply migration 0019 first. Recipes with nutrition_json IS NULL and at least one ingredient are
// candidates (oldest first, at most --limit per run: default 10, max 50). The dry run only counts
// and lists candidates: it makes NO model calls. With --apply each candidate gets one model call
// (default claude-haiku-5-5, override with NUTRITION_BACKFILL_MODEL) and a guarded UPDATE
// (`... AND nutrition_json IS NULL`), so re-running never overwrites anything and, once everything
// is filled, plans zero rows. Servings come from the stored value, else the legacy "Serves N."
// line, else 2 (reported as low confidence). The estimate calls go straight to the model, so they
// never touch any user's AI message quota.
//
// ANTHROPIC_API_KEY must be set in the environment for --apply (never printed by this script).
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const flag = (n) => argv.includes(n);
const opt = (n) => {
  const i = argv.indexOf(n);
  return i >= 0 ? argv[i + 1] : undefined;
};

const envName = opt('--env');
const local = flag('--local');
const apply = flag('--apply');
const usage =
  'Usage: --env staging | --local [--db <name>]   [--limit N (1-50, default 10)] [--apply]   (production is not supported)';
if (flag('--confirm-production') || envName === 'production') {
  console.error('Refusing: this backfill is staging/local only.\n' + usage);
  process.exit(2);
}
if (local === (envName !== undefined) || (envName !== undefined && envName !== 'staging')) {
  console.error(usage);
  process.exit(2);
}
const dbArg = opt('--db');
const dbName = dbArg ?? (local ? 'lardermind' : 'lardermind-staging');
if (!local && dbName !== 'lardermind-staging') {
  console.error('Refusing: remote runs only target the "lardermind-staging" database.');
  process.exit(2);
}

const target = local ? ['--local'] : ['--remote', '--env', 'staging'];
const wrangler = (extra) =>
  spawnSync('npx', ['wrangler', 'd1', 'execute', dbName, ...target, '--json', ...extra], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });

function query(sql) {
  const r = wrangler(['--command', sql]);
  if (r.status !== 0) throw new Error(`wrangler failed for "${sql.slice(0, 60)}": ${r.stderr || r.stdout}`);
  const parsed = JSON.parse(r.stdout);
  return (Array.isArray(parsed) ? parsed[0]?.results : parsed?.results) ?? [];
}

// Bundle the TS planner + estimator so the script and the vitest tests share one code path.
const tmp = mkdtempSync(join(tmpdir(), 'backfill-nutrition-'));
try {
  const out = join(tmp, 'nutrition.mjs');
  await build({
    stdin: {
      contents: `
        export * from './src/db/backfill-nutrition.ts';
        export { estimateNutrition } from './src/lib/nutrition.ts';
      `,
      resolveDir: root,
      sourcefile: 'entry.ts',
      loader: 'ts',
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: out,
    logLevel: 'silent',
  });
  const mod = await import(pathToFileURL(out).href);

  const limit = mod.parseBackfillLimit(opt('--limit'));
  if (limit === null) {
    console.error(`Invalid --limit (1-${mod.BACKFILL_MAX_LIMIT}).\n${usage}`);
    process.exit(2);
  }

  console.log(`Target: ${dbName} (${local ? 'local' : 'remote, env staging'}) — ${apply ? 'APPLY' : 'DRY RUN'}, limit ${limit}`);
  const recipes = query(
    `SELECT * FROM recipes WHERE nutrition_json IS NULL ORDER BY created_at ASC, id ASC LIMIT ${limit}`,
  );
  const ids = recipes.map((r) => r.id).filter((id) => /^[A-Za-z0-9_-]+$/.test(String(id)));
  const ingredients = ids.length
    ? query(`SELECT * FROM recipe_ingredients WHERE recipe_id IN (${ids.map((i) => `'${i}'`).join(',')}) ORDER BY sort_order ASC, rowid ASC`)
    : [];
  const plan = mod.planNutritionBackfill(recipes, ingredients);
  const defaulted = plan.candidates.filter((c) => c.servingsDefaulted).length;
  console.log(
    `Candidates: ${plan.candidates.length} (servings defaulted to 2, low confidence: ${defaulted}); skipped: ${plan.skipped.length}`,
  );
  for (const c of plan.candidates.slice(0, 5)) {
    console.log(`  e.g. ${c.id} "${c.recipe.meal_name}" servings=${c.recipe.servings}${c.servingsDefaulted ? ' (default)' : ''} ingredients=${c.recipe.ingredients.length}`);
  }

  if (!apply) {
    console.log('Dry run only (no model calls, nothing written). Re-run with --apply to estimate and write.');
  } else if (plan.candidates.length > 0) {
    const key = (process.env.ANTHROPIC_API_KEY || '').trim();
    if (!key) {
      console.error('ANTHROPIC_API_KEY is not set; cannot estimate.');
      process.exit(2);
    }
    const env = {
      ANTHROPIC_API_KEY: key,
      ANTHROPIC_MODEL: process.env.NUTRITION_BACKFILL_MODEL || 'claude-haiku-5-5',
      ANTHROPIC_THINKING: 'none',
      LLM_PROVIDER: 'anthropic',
    };
    const statements = [];
    let failed = 0;
    const now = Math.floor(Date.now() / 1000);
    for (const c of plan.candidates) {
      const n = await mod.estimateNutrition(env, c.recipe);
      const sql = n ? mod.nutritionBackfillSql(c.id, n, c.recipe.servings, now) : null;
      if (sql) statements.push(sql);
      else failed += 1;
    }
    console.log(`Estimated: ${statements.length}, failed/unusable: ${failed}`);
    if (statements.length > 0) {
      const file = join(tmp, 'backfill.sql');
      writeFileSync(file, statements.join('\n') + '\n');
      const r = wrangler(['--file', file]);
      if (r.status !== 0) throw new Error(`apply failed: ${r.stderr || r.stdout}`);
      console.log('Applied. Re-run (dry) to see the remaining candidates.');
    }
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
