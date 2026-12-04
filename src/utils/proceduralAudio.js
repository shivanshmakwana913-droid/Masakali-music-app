// 0-KB Procedural Ambient Rain & Lo-Fi Vinyl Crackle Buffers (Web Audio API)

/**
 * Create a 2-second looping pink/brownish noise buffer for soft Rain Ambience
 */
export function createRainNoiseBuffer(ctx) {
  const sampleRate = ctx.sampleRate || 44100;
  const length = sampleRate * 2;
  const buffer = ctx.createBuffer(2, length, sampleRate);

  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    let b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99765 * b0 + white * 0.099046;
      b1 = 0.96300 * b1 + white * 0.2965164;
      b2 = 0.57000 * b2 + white * 1.0526913;
      data[i] = (b0 + b1 + b2 + white * 0.1848) * 0.08;
    }
  }
  return buffer;
}

/**
 * Create a 3-second looping sparse impulse buffer for warm Lo-Fi Vinyl Crackle
 */
export function createVinylCrackleBuffer(ctx) {
  const sampleRate = ctx.sampleRate || 44100;
  const length = sampleRate * 3;
  const buffer = ctx.createBuffer(2, length, sampleRate);

  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    let last = 0;
    for (let i = 0; i < length; i++) {
      // Subtle floor hiss
      const hiss = (Math.random() * 2 - 1) * 0.015;
      // Occasional warm crackle pop
      const pop = Math.random() < 0.0009 ? (Math.random() * 2 - 1) * 0.65 : 0;
      last = last * 0.72 + (hiss + pop) * 0.28;
      data[i] = last;
    }
  }
  return buffer;
}
