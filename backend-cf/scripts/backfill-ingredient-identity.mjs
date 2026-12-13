#!/usr/bin/env node
// One-off, idempotent backfill for migration 0018 (ingredient identity). STAGING / LOCAL ONLY.
//
//   node scripts/backfill-ingredient-identity.mjs --env staging            # DRY RUN (default)
//   node scripts/backfill-ingredient-identity.mjs --env staging --apply    # write
//   node scripts/backfill-ingredient-identity.mjs --local [--db lardermind] [--apply]
//
// Apply migration 0018 first. The script reads the rows through `wrangler d1 execute --json`,
// plans the changes with src/db/backfill-identity.ts (legacy name suffixes -> amount_note,
// canonical_key, folders.system_key, duplicate shopping rows collapsed) and, with --apply,
// executes the generated SQL. Re-running it plans zero statements. Production is NOT supported.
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
if (local === (envName !== undefined) || (envName !== undefined && envName !== 'staging')) {
  console.error('Usage: --env staging | --local   [--db <name>] [--apply]   (production is not supported)');
  process.exit(2);
}
const dbName = opt('--db') ?? (local ? 'lardermind' : 'lardermind-staging');
if (!local && dbName === 'lardermind') {
  console.error('Refusing: "lardermind" is the production database name. Use --env staging.');
  process.exit(2);
}

const target = local ? ['--local'] : ['--remote', '--env', envName];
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

// Bundle the TS planner (pure functions) so the script and the vitest test share one code path.
const tmp = mkdtempSync(join(tmpdir(), 'backfill-identity-'));
try {
  const out = join(tmp, 'planner.mjs');
  await build({
    entryPoints: [join(root, 'src/db/backfill-identity.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: out,
    logLevel: 'silent',
  });
  const { planIdentityBackfill } = await import(pathToFileURL(out).href);

  console.log(`Target: ${dbName} (${local ? 'local' : `remote, env ${envName}`}) — ${apply ? 'APPLY' : 'DRY RUN'}`);
  const input = {
    recipeIngredients: query('SELECT * FROM recipe_ingredients'),
    shopping: query('SELECT * FROM shopping_list_items'),
    pantry: query('SELECT * FROM pantry_items'),
    folders: query('SELECT * FROM folders'),
  };
  const plan = planIdentityBackfill(input);
  console.log('Rows to change:', JSON.stringify(plan.counts));
  console.log(`Statements: ${plan.statements.length}`);
  for (const s of plan.statements.slice(0, 5)) console.log('  e.g.', s.slice(0, 160));

  if (!apply) {
    console.log('Dry run only. Re-run with --apply to write.');
  } else if (plan.statements.length > 0) {
    const file = join(tmp, 'backfill.sql');
    // D1 limits statements per file/batch; write in chunks.
    const CHUNK = 500;
    for (let i = 0; i < plan.statements.length; i += CHUNK) {
      writeFileSync(file, plan.statements.slice(i, i + CHUNK).join('\n') + '\n');
      const r = wrangler(['--file', file]);
      if (r.status !== 0) throw new Error(`apply failed at chunk ${i / CHUNK}: ${r.stderr || r.stdout}`);
    }
    console.log('Applied. Re-run (dry) to confirm "Statements: 0".');
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
