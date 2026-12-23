import { spawnSync } from 'node:child_process';

// Accepted risk: see "Accepted dependency advisories" in SECURITY.md.
const ignored = new Set([
  'GHSA-42h4-gpjh-8xhf',
  'GHSA-67qx-9g9r-35qr',
  'GHSA-wp8c-jm64-5g84',
]);

const { stdout, stderr } = spawnSync('npm', ['audit', '--omit=dev', '--json'], { encoding: 'utf8' });
let report;
try { report = JSON.parse(stdout); } catch { report = null; }
if (!report?.vulnerabilities) {
  console.error('npm audit did not return a report.', stdout, stderr);
  process.exit(1);
}

const advisories = new Map();
for (const { via } of Object.values(report.vulnerabilities)) {
  for (const advisory of via) {
    if (typeof advisory === 'object' && ['high', 'critical'].includes(advisory.severity)) {
      advisories.set(advisory.url.split('/').pop(), advisory);
    }
  }
}

for (const id of ignored) {
  console.log(advisories.has(id) ? `Ignored: ${id}` : `Not reported as high or critical, remove from the ignore list: ${id}`);
}
const failures = [...advisories].filter(([id]) => !ignored.has(id));
for (const [id, { name, severity, title }] of failures) console.error(`${severity}: ${name}: ${title} (${id})`);
if (failures.length) process.exit(1);
console.log('No other high or critical advisories.');
