import { createAgent } from './server.mjs';

const token = process.env.SANDBOX_TOKEN ?? '';
const root = process.env.SANDBOX_ROOT || '/workspace';
const port = Number(process.env.SANDBOX_AGENT_PORT) || 7070;

const agent = await createAgent({ root, token, port });
const listening = await agent.listen();

console.log(`Devr sandbox agent on :${listening}, project at ${agent.root}`);

if (await agent.resume()) {
  console.log('Started the app again.');
}

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, async () => {
    await agent.close();
    process.exit(0);
  });
}
