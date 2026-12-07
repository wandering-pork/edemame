// Results summary for the model quality test (Usage tracking U.8): joins a run's results.csv, the
// agent's scored sheet and the scoring key, and writes summary.csv + summary.md (cost vs accuracy
// per feature per model) into the run folder.
//
// From src/:  npx tsx ../scripts/ai-eval/summarise.ts --run ../scripts/ai-eval/out/<run>
//             [--scores path/to/scored-sheet.csv]   (default: <run>/scoring-sheet.csv)
import { readFileSync, writeFileSync } from 'fs';
import { join, resolve } from 'path';
import { FEATURES, parseCsv, summarise, toCsv, SUMMARY_COLUMNS } from './lib';

function main() {
  const argv = process.argv.slice(2);
  const opt = (name: string) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const runDir = opt('--run');
  if (!runDir) {
    console.log('Usage (from src/): npx tsx ../scripts/ai-eval/summarise.ts --run <run folder> [--scores <scored sheet.csv>]');
    process.exit(1);
  }
  const dir = resolve(runDir);
  const results = parseCsv(readFileSync(join(dir, 'results.csv'), 'utf-8'));
  const key = parseCsv(readFileSync(join(dir, 'scoring-key.csv'), 'utf-8'));
  const scores = parseCsv(readFileSync(resolve(opt('--scores') ?? join(dir, 'scoring-sheet.csv')), 'utf-8'));

  const { rows, warnings } = summarise(results, key, scores);
  for (const w of warnings) console.warn(w);
  writeFileSync(join(dir, 'summary.csv'), toCsv(SUMMARY_COLUMNS, rows));

  const pct = (v: unknown) => (v === '' || v === null || v === undefined ? '-' : `${v}%`);
  const usd = (v: unknown) => (typeof v === 'number' ? `$${v.toFixed(4)}` : '-');
  const md: string[] = [
    '# Model quality test: results', '',
    `Run: \`${dir.split(/[\\/]/).pop()}\`. Accuracy = answers scored "correct" by the registered agent (blind); acceptable = correct + minor issue. Passport scans are scored automatically (fields matched). Costs from api/_lib/aiPricing.ts (or a --price given on the command line); "-" = no price known.`,
    '',
  ];
  for (const feature of FEATURES) {
    const featureRows = rows.filter((r) => r.feature === feature);
    if (featureRows.length === 0) continue;
    md.push(`## ${feature}`, '', '| Model | Answers | Failed | Scored | Accuracy | Acceptable | Passport fields | Avg latency | Avg cost / call | Cost per 1,000 |', '|---|---|---|---|---|---|---|---|---|---|');
    for (const r of featureRows) {
      md.push(`| ${r.model} | ${r.answers} | ${r.failed} | ${r.scored} | ${pct(r.accuracy_pct)} | ${pct(r.acceptable_pct)} | ${pct(r.passport_fields_pct)} | ${r.avg_latency_ms} ms | ${usd(r.avg_cost_usd)} | ${usd(r.cost_per_1000_usd)} |`);
    }
    md.push('');
  }
  md.push('## Recommendation', '', '_Written by the team after reading the table above: per feature, the cheapest model whose accuracy is close enough to the current one, e.g. "Edie and task plans on Haiku 5.5; eligibility stays on Gemini Flash". Production only changes in a separate PR setting AI_MODEL_<FEATURE>, after Legal 2._', '');
  writeFileSync(join(dir, 'summary.md'), md.join('\n'));
  console.log(`Wrote summary.csv and summary.md to ${dir}`);
}

main();
