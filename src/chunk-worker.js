import { generateForestChunkData } from './chunk-generation.js';

self.addEventListener('message', (event) => {
  const message = event.data || {};
  const id = Number(message.id);
  if (!Number.isInteger(id) || !message.options) return;
  try {
    const trees = generateForestChunkData(message.options);
    self.postMessage({ id, trees });
  } catch (error) {
    self.postMessage({ id, error: error && error.message ? error.message : String(error) });
  }
});