// A scripted provider captures exactly what Pi would send to a model.
import { fauxProvider, fauxAssistantMessage as reply, fauxToolCall } from '@earendil-works/pi-ai';
import { writeFileSync } from 'node:fs';

export default function (pi) {
  const faux = fauxProvider();
  const call = (name, args) => reply(fauxToolCall(name, args), { stopReason: 'toolUse' });
  const read = { action: 'read', tab: 7 };
  const shot = { action: 'screenshot', tab: 7 };
  const code = `
    const apiDoc = await api('browser');
    const first = await tools.browser(${JSON.stringify(read)});
    const second = await tools.browser({...${JSON.stringify(read)}, offset: first.next});
    image(await tools.browser(${JSON.stringify(shot)}));
    return [JSON.stringify(apiDoc).includes('screenshot'), first.text.length + second.text.length];`;
  const steps = {
    direct: [call('browser', read), call('browser', shot)],
    nested: [call('codemode', { code })],
    excluded: [],
  }[process.env.SCENARIO];
  faux.setResponses([
    ...steps,
    async ({ messages }) => {
      writeFileSync('messages.json', JSON.stringify(messages));
      return reply('done');
    },
  ]);
  pi.registerProvider(faux.provider);
}
