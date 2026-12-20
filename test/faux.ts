// A scripted provider captures exactly what Pi would send to a model.
import { fauxProvider, fauxAssistantMessage as reply, fauxToolCall } from '@earendil-works/pi-ai';
import { readFileSync, writeFileSync } from 'node:fs';

export default function (pi) {
  const faux = fauxProvider();
  const call = (name, args) => reply(fauxToolCall(name, args), { stopReason: 'toolUse' });
  const js = {
    method: 'Runtime.evaluate',
    tabId: 7,
    params: { expression: 'document.title', returnByValue: true },
  };
  const tree = { method: 'Accessibility.getFullAXTree', tabId: 7 };
  const shot = { method: 'Page.captureScreenshot', tabId: 7, params: { format: 'jpeg' } };
  const code = `
    const apiDoc = await api('browser');
    const value = await tools.browser(${JSON.stringify(js)});
    const tree = await tools.browser(${JSON.stringify(tree)});
    const tab = await tools.browser({method:'tabs.create',params:[{active:false}]});
    image(await tools.browser(${JSON.stringify(shot)}));
    return [JSON.stringify(apiDoc).includes('tabId'), value.result.value.length, tree.nodes.length, tab.id];`;
  const steps = {
    direct: [call('browser', js), call('browser', shot), call('browser', tree)],
    nested: [call('codemode', { code })],
    excluded: [],
  }[process.env.SCENARIO];
  faux.setResponses([
    ...steps,
    async ({ messages }) => {
      if (process.env.SCENARIO === 'direct') {
        const path = messages.at(-1).content[0].text.match(/Full result: (.+) \(removed/)?.[1];
        if (path)
          writeFileSync('file.json', JSON.stringify({ path, count: JSON.parse(readFileSync(path)).nodes.length }));
      }
      writeFileSync('messages.json', JSON.stringify(messages));
      return reply('done');
    },
  ]);
  pi.registerProvider(faux.provider);
}
