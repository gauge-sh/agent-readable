import { agents, patterns } from '@mintlify/agent-traffic';
import { readFile, writeFile } from 'node:fs/promises';
// Regenerate when updating the pinned dataset. Plain JS keeps middleware compatible
// with older Next.js/Babel parsers that cannot parse JSON import attributes.
const crawlers = agents.filter(agent => agent.category === 'ai-crawler');
const combine = list => ({
  source: list.flatMap(agent => agent.userAgents).map(source => `(?:${source.replace(/\(\?<\w+>/g, '(?:')})`).join('|'),
  flags: 'i',
});
const selected = {
  agent: { source: patterns.agent.source, flags: patterns.agent.flags },
  'ai-crawler': combine(crawlers.filter(agent => agent.kind !== 'training')),
  'training-crawler': combine(crawlers.filter(agent => agent.kind === 'training')),
};
await writeFile(new URL('../src/agent-patterns.js', import.meta.url), `// Generated from @mintlify/agent-traffic 0.1.0 (MIT). See agent-patterns.LICENSE.\n// Regenerate with: node scripts/generate-agent-patterns.js\nexport const patterns = Object.fromEntries(Object.entries(${JSON.stringify(selected, null, 2)}).map(([key, { source, flags }]) => [key, new RegExp(source, flags)]));\n`);
await writeFile(new URL('../src/agent-patterns.LICENSE', import.meta.url), await readFile(new URL('../node_modules/@mintlify/agent-traffic/LICENSE', import.meta.url)));
