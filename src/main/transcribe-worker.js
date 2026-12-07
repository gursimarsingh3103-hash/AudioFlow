// Runs in a separate background process so the window never freezes while transcribing.
const { transcribe } = require('./transcriber');

process.parentPort.on('message', async (e) => {
  const job = e.data;
  try {
    const result = await transcribe({
      ...job,
      onProgress: (p) => process.parentPort.postMessage({ type: 'progress', ...p }),
    });
    process.parentPort.postMessage({ type: 'done', result });
  } catch (err) {
    process.parentPort.postMessage({ type: 'error', message: err && err.message ? err.message : String(err) });
  }
});
