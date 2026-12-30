/**
 * 角色卡产物 UI 方案稿 · 公共脚本
 * 波形条按 MobileNodeWaveform 同口径生成（64 根、nodeId 哈希确定性占位）。
 */
(function () {
  function hashPeaks(seed, n) {
    let h = 2166136261;
    const s = String(seed || 'seed');
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    const out = [];
    for (let i = 0; i < n; i++) {
      h ^= h << 13; h >>>= 0;
      h ^= h >> 17;
      h ^= h << 5; h >>>= 0;
      const base = (h % 1000) / 1000;
      // 语音包络：中间段能量高，两端衰减
      const env = Math.sin((Math.PI * (i + 0.5)) / n) ** 0.6;
      out.push(Math.max(0.08, Math.min(1, base * 0.7 + 0.3) * (0.35 + 0.65 * env)));
    }
    return out;
  }

  function renderWave(el) {
    const n = Number(el.dataset.bars || 64);
    const seed = el.dataset.seed || 'audio';
    const played = Number(el.dataset.played || 0);
    const peaks = hashPeaks(seed, n);
    const frag = document.createDocumentFragment();
    peaks.forEach((p, i) => {
      const b = document.createElement('i');
      b.style.height = Math.round((8 + 92 * p) * 10) / 10 + '%';
      if (played > 0 && (i + 1) / n <= played) b.className = 'on';
      frag.appendChild(b);
    });
    el.appendChild(frag);
  }

  document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('.wave').forEach(renderWave);
  });
})();
