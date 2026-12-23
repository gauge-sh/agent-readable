#!/usr/bin/env node
import { parseArgs } from 'node:util';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { init, build, check, checkLocal, setupVercel, setupNetlify, setupAsk } from './index.js';
import { validateAskConfig } from './ask.js';

function parseHeaderFlags(entries = []) {
  const headers = {};
  for (const raw of entries) {
    const sep = raw.indexOf(':');
    if (sep <= 0) throw new Error(`Invalid --header value (expected "Name: Value"): ${raw}`);
    const key = raw.slice(0, sep).trim();
    const value = raw.slice(sep + 1).trim();
    if (!key || /[\r\n]/.test(key) || /[\r\n]/.test(value)) throw new Error(`Invalid --header value: ${raw}`);
    headers[key] = value;
  }
  return headers;
}

try {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    cwd: { type: 'string' }, target: { type: 'string' }, input: { type: 'string' }, 'build-command': { type: 'string' }, site: { type: 'string' }, path: { type: 'string', multiple: true },
    'ask-endpoint': { type: 'string' }, 'ask-path': { type: 'string' }, endpoint: { type: 'string' },
    manifest: { type: 'string' }, local: { type: 'boolean' }, header: { type: 'string', multiple: true }, 'skip-heading-check': { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
  } });
  const cwd = path.resolve(values.cwd || process.cwd());
  const [command, target] = positionals;
  if (values.help || !command) {
    console.log(`agent-readable\n\n  init --site https://example.com [--input out] [--ask-endpoint https://ask.example.com/ask] [--ask-path /ask] [--cwd dir]\n  setup-ask --endpoint https://ask.example.com/ask [--path /ask] [--cwd dir]\n  setup-vercel --build-command "<static site build command>" [--cwd dir]\n  setup-netlify --build-command "<static site build command>" [--cwd dir]\n  build [--target vercel|netlify] [--cwd dir]\n  check https://example.com [--path /docs] [--manifest file] [--ask-path /ask] [--header "Name: Value"] [--skip-heading-check] [--json]\n  check --local [--target vercel|netlify] [--cwd dir] [--path /docs] [--skip-heading-check] [--json]\n\nBuild expects a static HTML export, default: out/.\nOutput: .vercel/output (default) or .netlify/agent-readable/output with the Netlify target.\nCheck defaults to /; use --manifest or --local to check every generated page.`);
  } else if (command === 'init') {
    if (!values.site) throw new Error('init requires --site https://example.com');
    if (values.endpoint !== undefined && values['ask-endpoint'] === undefined) {
      throw new Error('init uses --ask-endpoint <url> (not --endpoint). Example: agent-readable init --site https://example.com --ask-endpoint https://ask.example.com/ask');
    }
    if (values.path?.length && values['ask-path'] === undefined) {
      throw new Error('init uses --ask-path <path> (not --path). Example: --ask-path /ask');
    }
    await init(cwd, values.site, values.input, { askEndpoint: values['ask-endpoint'], askPath: values['ask-path'] });
    console.log('Created agent-readable.json. Build your static site, then run agent-readable build.');
  } else if (command === 'setup-ask') {
    if (values['ask-endpoint'] !== undefined && values.endpoint === undefined) {
      throw new Error('setup-ask uses --endpoint <url> (not --ask-endpoint). Example: agent-readable setup-ask --endpoint https://ask.example.com/ask');
    }
    if (values['ask-path'] !== undefined && !values.path?.length) {
      throw new Error('setup-ask uses --path <path> (not --ask-path). Example: --path /ask');
    }
    if (values.path && values.path.length > 1) {
      throw new Error('setup-ask accepts at most one --path value (e.g. --path /ask).');
    }
    const updated = await setupAsk(cwd, { endpoint: values.endpoint, path: values.path?.[0] });
    console.log(`Configured Ask endpoint in agent-readable.json (${updated.ask.path || '/ask'} -> ${updated.ask.endpoint}). Run agent-readable build to update routes, Markdown pages, and llms.txt.`);
  } else if (command === 'setup-vercel') {
    await setupVercel(cwd, values['build-command']);
    console.log('Configured vercel.json for static Git builds. Commit it with agent-readable.json. The supplied command must produce static HTML and must not run agent-readable itself.');
  } else if (command === 'setup-netlify') {
    await setupNetlify(cwd, values['build-command']);
    console.log('Configured netlify.toml and agent-readable.json for static Netlify builds.');
  } else if (command === 'build') {
    const result = await build(cwd, { target: values.target });
    console.log(`Generated ${result.pages.length} Markdown pages; skipped ${result.skipped.length}.\n${result.target} artifact: ${path.join(cwd, result.target === 'netlify' ? '.netlify/agent-readable/output' : '.vercel/output')}`);
  } else if (command === 'check') {
    const headers = parseHeaderFlags(values.header);
    let result;
    if (values.local) {
      if (values['ask-path'] !== undefined) {
        throw new Error('--ask-path verifies a live Ask endpoint and cannot be combined with --local. Run: agent-readable check https://example.com --ask-path /ask');
      }
      result = await checkLocal(cwd, { target: values.target, paths: values.path, skipHeadingCheck: values['skip-heading-check'], headers });
    } else {
      if (!target) throw new Error('check requires a site URL (or pass --local to verify .vercel/output)');
      let paths = values.path;
      let manifest;
      if (values.manifest) {
        manifest = JSON.parse(await readFile(path.resolve(cwd, values.manifest), 'utf8'));
        paths = manifest.pages.map(p => p.route);
      }
      let askPath = values['ask-path'];
      if (askPath === undefined && manifest) {
        askPath = manifest.ask?.path;
      } else if (askPath === undefined) {
        try {
          const rawConfig = JSON.parse(await readFile(path.join(cwd, 'agent-readable.json'), 'utf8'));
          if (rawConfig?.ask !== undefined) askPath = validateAskConfig(rawConfig.ask).path;
        } catch (error) {
          if (error?.code !== 'ENOENT') throw error;
        }
      }
      result = await check(target, paths, { manifest, skipHeadingCheck: values['skip-heading-check'], headers, askPath });
    }
    if (values.json) console.log(JSON.stringify(result, null, 2));
    else for (const entry of [...result.pages, ...(result.ask ? [result.ask] : [])]) {
      console.log(`${entry.ok ? 'PASS' : 'FAIL'} ${entry.url}`);
      for (const item of entry.checks) console.log(`  ${item.ok ? '✓' : '✗'} ${item.name}${item.detail ? ` — ${item.detail}` : ''}`);
    }
    if (!result.ok) process.exitCode = 1;
  } else throw new Error(`Unknown command: ${command}`);
} catch (error) {
  let message = error.message;
  if (error?.code === 'EEXIST' && error.path?.endsWith('agent-readable.json')) {
    message = 'agent-readable.json already exists. Edit it directly or use agent-readable setup-ask --endpoint <url>.';
  } else if (error?.code === 'ENOENT' && error.path?.endsWith('agent-readable.json')) {
    message = 'agent-readable.json not found. Run agent-readable init --site https://example.com first.';
  }
  console.error(`agent-readable: ${message}`);
  process.exitCode = 1;
}
