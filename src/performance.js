const PHASE_LABELS = {
  player: 'Игрок', wildlife: 'Животные', survival: 'Выживание',
  world: 'Мир и чанки', environment: 'Небо и освещение', water: 'Вода',
  hud: 'Интерфейс', occlusion: 'Окклюзия', render: 'Отрисовка',
};

export function createPerformanceMonitor(renderer, scene, getWorldStats = () => null) {
  const panel = document.createElement('pre');
  panel.className = 'performance-monitor';
  panel.hidden = true;
  panel.setAttribute('aria-live', 'off');
  panel.setAttribute('aria-label', 'Диагностика производительности');
  document.body.appendChild(panel);
  const button = document.getElementById('performance-toggle');
  const samples = [];
  const phases = Object.create(null);
  let visible = false;
  let lastPaint = 0;
  let lastCpuMs = 0;

  function setVisible(next) {
    visible = Boolean(next);
    panel.hidden = !visible;
    if (button) button.textContent = visible ? 'СКРЫТЬ СТАТИСТИКУ (F3)' : 'ПОКАЗАТЬ СТАТИСТИКУ (F3)';
    if (visible) renderPanel(performance.now());
  }

  function measure(name, callback) {
    if (!visible) return callback();
    const start = performance.now();
    try { return callback(); }
    finally { phases[name] = performance.now() - start; }
  }

  function average() {
    if (!samples.length) return 0;
    return samples.reduce((sum, sample) => sum + sample.frame, 0) / samples.length;
  }

  function percentile(ratio) {
    if (!samples.length) return 0;
    const values = samples.map((sample) => sample.frame).sort((a, b) => a - b);
    return values[Math.min(values.length - 1, Math.floor((values.length - 1) * ratio))] || 0;
  }

  function renderPanel(now) {
    const avgFrame = average();
    const fps = avgFrame > 0 ? 1000 / avgFrame : 0;
    const phaseRows = Object.entries(PHASE_LABELS).map(([key, label]) => {
      const ms = Number(phases[key]) || 0;
      return label.padEnd(17, ' ') + ' ' + ms.toFixed(1).padStart(6, ' ') + ' мс';
    });
    const info = renderer.info;
    const memory = info?.memory || {};
    const calls = info?.render || {};
    const world = getWorldStats?.() || {};
    const heap = performance.memory?.usedJSHeapSize;
    let objectCount = 0;
    scene.traverse(() => { objectCount++; });
    const chunkText = [['террейн', world.terrain], ['лес', world.forest],
      ['кусты', world.cover], ['камни', world.rocks]]
      .filter((entry) => Number.isFinite(entry[1]))
      .map(([label, count]) => label + ': ' + count).join('  ·  ') || 'нет данных';
    const heapText = Number.isFinite(heap) ? '\nПамять JS: ' + (heap / 1048576).toFixed(0) + ' МБ' : '';
    panel.textContent = [
      'TITAN PERFORMANCE  ·  F3',
      'FPS: ' + fps.toFixed(0) + '   кадр: ' + avgFrame.toFixed(1) + ' мс   p95: ' + percentile(0.95).toFixed(1) + ' мс',
      'CPU кадра: ' + lastCpuMs.toFixed(1) + ' мс   DPR: ' + renderer.getPixelRatio().toFixed(2),
      ...phaseRows,
      'Draw calls: ' + (calls.calls ?? 0) + '   triangles: ' + (calls.triangles ?? 0).toLocaleString('ru-RU'),
      'Геометрии: ' + (memory.geometries ?? 0) + '   текстуры: ' + (memory.textures ?? 0) + '   объектов сцены: ' + objectCount,
      'Чанки: ' + chunkText + heapText,
    ].join('\n');
    lastPaint = now;
  }

  function endFrame(frameMs, cpuMs) {
    samples.push({ frame: Math.max(0, Math.min(250, Number(frameMs) || 0)) });
    if (samples.length > 180) samples.shift();
    lastCpuMs = Math.max(0, Number(cpuMs) || 0);
    if (!visible) return;
    const now = performance.now();
    if (now - lastPaint >= 250) renderPanel(now);
  }

  button?.addEventListener('click', () => setVisible(!visible));
  return { measure, endFrame, toggle() { setVisible(!visible); }, setVisible, get visible() { return visible; } };
}