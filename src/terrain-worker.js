import { generateTerrainChunkData } from './terrain-generation.js';

self.addEventListener('message', (event) => {
  const message = event.data || {};
  const id = Number(message.id);
  if (!Number.isInteger(id) || !message.options) return;
  try {
    const data = generateTerrainChunkData(message.options);
    if (!data) { self.postMessage({ id, data: null }); return; }
    const transfer = [data.positions.buffer, data.colors.buffer, data.uvs.buffer, data.normals.buffer,
      data.normalIndices.buffer, data.indices.buffer, data.lowIndices.buffer];
    self.postMessage({ id, data }, transfer);
  } catch (error) {
    self.postMessage({ id, error: error && error.message ? error.message : String(error) });
  }
});