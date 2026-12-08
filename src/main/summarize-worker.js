// Runs in its own background process so the window stays smooth while the summary model works.
const { summarize, SYSTEM_PROMPT } = require('./summarizer');

const post = (m) => process.parentPort.postMessage(m);

process.parentPort.on('message', async (e) => {
  const { modelPath, text, title } = e.data;
  let llama;
  try {
    post({ type: 'progress', step: 'Starting the summary model', percent: null });
    // node-llama-cpp is an ES module, so it is loaded with import().
    const { getLlama, LlamaChatSession } = await import('node-llama-cpp');
    // Use the ready-made engine that ships with the app; never try to compile one.
    llama = await getLlama({ build: 'never', gpu: 'auto' });
    const model = await llama.loadModel({ modelPath });
    const context = await model.createContext({ contextSize: Math.min(8192, model.trainContextSize || 8192) });
    const session = new LlamaChatSession({ contextSequence: context.getSequence(), systemPrompt: SYSTEM_PROMPT });
    const ask = async (prompt) => {
      session.resetChatHistory();
      return session.prompt(prompt, { maxTokens: 700, temperature: 0.2, repeatPenalty: { penalty: 1.1 } });
    };
    const count = (t) => model.tokenize(t).length;
    const result = await summarize({
      text,
      title,
      ask,
      count,
      maxInputTokens: 3000,
      onProgress: (step, percent) => post({ type: 'progress', step, percent }),
    });
    post({ type: 'done', result });
  } catch (err) {
    post({ type: 'error', message: err && err.message ? err.message : String(err) });
  } finally {
    try {
      await llama?.dispose();
    } catch {
      /* ignore */
    }
    // The main process ends this helper once it has the answer.
  }
});
