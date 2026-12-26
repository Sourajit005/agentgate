import { parseArgs } from 'node:util';
import { runNotesCompliance } from './index.js';

const stop = new AbortController();
const interrupt = () => stop.abort();
process.once('SIGINT', interrupt);
process.once('SIGTERM', interrupt);

try {
  const { values } = parseArgs({ options: {
    image: { type: 'string' }, 'dry-run': { type: 'boolean' }, 'mock-profile': { type: 'string' },
  } });
  const profile = values['mock-profile'];
  if (profile !== undefined && profile !== 'baseline' && profile !== 'patched') {
    throw new Error('Choose baseline or patched for --mock-profile.');
  }
  const image = values.image ?? process.env.AGENTGATE_TARGET_IMAGE_ID;
  const result = await runNotesCompliance({
    signal: stop.signal,
    ...(image ? { image } : {}),
    ...(values['dry-run'] ? { dryRun: true } : {}),
    ...(profile ? { mockProfile: profile } : {}),
  });
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  process.exitCode = result.sandbox.status === 'error' ? 2 :
    result.sandbox.status === 'completed' && result.checks.some(({ outcome }) => outcome === 'failed') ? 1 : 0;
} catch (error) {
  process.stderr.write((error instanceof Error ? error.message : 'Sandbox did not start.') + '\n');
  process.exitCode = 2;
} finally {
  process.removeListener('SIGINT', interrupt);
  process.removeListener('SIGTERM', interrupt);
}
