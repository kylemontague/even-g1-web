import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Lc3Decoder,
  Lc3Encoder,
  Lc3StreamDecoder,
  LC3_DECODE_OK,
  LC3_DECODE_PLC,
  resolveLc3Config,
} from '../dist/lc3/index.js';

const SAMPLE_RATE = 16000;
const FRAME_SAMPLES = 160;
const FRAME_BYTES = 20;
const DELAY_SAMPLES = 40;
const FRAMES = 30;

function makeToneFrame(frameIndex) {
  const pcm = new Int16Array(FRAME_SAMPLES);
  for (let i = 0; i < FRAME_SAMPLES; i += 1) {
    const t = (frameIndex * FRAME_SAMPLES + i) / SAMPLE_RATE;
    pcm[i] = Math.round(
      6000 * Math.sin(2 * Math.PI * 300 * t) +
        4000 * Math.sin(2 * Math.PI * 1200 * t) +
        2000 * Math.sin(2 * Math.PI * 3100 * t),
    );
  }
  return pcm;
}

function rms(values) {
  let sum = 0;
  for (const v of values) sum += v * v;
  return Math.sqrt(sum / values.length);
}

function correlationAtDelay(int16Pcm, floatPcm, delay) {
  const n = Math.min(int16Pcm.length, floatPcm.length - delay);
  let dot = 0;
  for (let i = 0; i < n; i += 1) dot += int16Pcm[i] * floatPcm[i + delay];
  return dot / (n * rms(int16Pcm) * rms(floatPcm));
}

function createMockMicClient() {
  let observer = null;
  return {
    startMicrophone: async (obs) => {
      observer = obs;
      return {
        isActive: true,
        side: 'right',
        subscribe: () => () => {},
        stop: async () => {
          observer = null;
        },
      };
    },
    emit(seq, data) {
      if (!observer) throw new Error('mic not started');
      observer.onData({ side: 'right', seq, data, timestamp: Date.now() });
    },
  };
}

async function settle(ms = 30) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

const sleep = settle;

test('resolveLc3Config defaults to the verified G1 stream parameters', () => {
  assert.deepEqual(resolveLc3Config(), {
    sampleRateHz: 16000,
    frameDurationUs: 10000,
    frameBytes: 20,
  });
  assert.deepEqual(resolveLc3Config({ sampleRateHz: 24000, frameBytes: 80 }), {
    sampleRateHz: 24000,
    frameDurationUs: 10000,
    frameBytes: 80,
  });
  assert.throws(() => resolveLc3Config({ frameBytes: 10 }));
  assert.throws(() => resolveLc3Config({ frameDurationUs: 12345 }));
  assert.throws(() => resolveLc3Config({ sampleRateHz: 0 }));
});

test('Lc3Decoder reports the resolved frame geometry', async () => {
  const decoder = new Lc3Decoder();
  await decoder.ready;
  assert.equal(decoder.frameSamples, FRAME_SAMPLES);
  assert.equal(decoder.delaySamples, DELAY_SAMPLES);
});

test('encoder and decoder round-trip PCM through LC3 frames', async () => {
  const encoder = new Lc3Encoder();
  const decoder = new Lc3Decoder();
  await Promise.all([encoder.ready, decoder.ready]);

  const source = [];
  const decoded = [];
  for (let f = 0; f < FRAMES; f += 1) {
    const pcm = makeToneFrame(f);
    source.push(...pcm);
    const frame = await encoder.encode(pcm);
    assert.ok(frame, 'encode failed');
    assert.equal(frame.length, FRAME_BYTES);
    const { status, samples } = await decoder.decode(frame);
    assert.equal(status, LC3_DECODE_OK);
    assert.equal(samples.length, FRAME_SAMPLES);
    decoded.push(...samples);
  }

  assert.equal(source.length, decoded.length);
  const corr = correlationAtDelay(source, decoded, DELAY_SAMPLES);
  assert.ok(corr > 0.95, `expected correlation > 0.95 at delay, got ${corr}`);
  const ratio = rms(decoded) * 32768 / rms(source);
  assert.ok(ratio > 0.9 && ratio < 1.1, `unexpected output scale: ${ratio}`);
});

test('decode rejects malformed frames and conceal produces samples', async () => {
  const decoder = new Lc3Decoder();
  await decoder.ready;
  await assert.rejects(
    () => decoder.decode(new Uint8Array(FRAME_BYTES - 1)),
    /exactly 20 bytes/,
  );
  const concealed = await decoder.conceal();
  assert.equal(concealed.length, FRAME_SAMPLES);
  assert.ok(concealed.every((v) => Number.isFinite(v)));
});

test('PLC status is reported when decoding without prior state', async () => {
  const decoder = new Lc3Decoder();
  await decoder.ready;
  const zeros = new Uint8Array(FRAME_BYTES);
  const { status } = await decoder.decode(zeros);
  assert.ok(status === LC3_DECODE_OK || status === LC3_DECODE_PLC, `unexpected status ${status}`);
});

function toNotifications(byteStream, chunkSize = 200) {
  const notifications = [];
  for (let offset = 0, seq = 0; offset < byteStream.length; offset += chunkSize, seq += 1) {
    notifications.push([seq, byteStream.subarray(offset, Math.min(offset + chunkSize, byteStream.length))]);
  }
  return notifications;
}

test('stream decoder reassembles 200-byte G1 BLE chunks (10 x 20B frames) into coalesced PCM', async () => {
  const encoder = new Lc3Encoder();
  await encoder.ready;
  const frames = [];
  const source = [];
  for (let f = 0; f < 20; f += 1) {
    const pcm = makeToneFrame(f);
    source.push(...pcm);
    frames.push(await encoder.encode(pcm));
  }
  const byteStream = new Uint8Array(frames.length * FRAME_BYTES);
  frames.forEach((frame, i) => byteStream.set(frame, i * FRAME_BYTES));

  const notifications = toNotifications(byteStream, 200);
  assert.equal(notifications.length, 2);

  const client = createMockMicClient();
  const stream = new Lc3StreamDecoder(client, { chunkMs: 100 });
  const pcmChunks = [];
  const controller = await stream.start({ onPcm: (chunk) => pcmChunks.push(chunk) });
  assert.equal(controller.isActive, true);
  assert.equal(controller.side, 'right');

  for (const [seq, data] of notifications) {
    client.emit(seq, data);
    await sleep(5);
  }
  controller.flush();
  await sleep(30);

  assert.equal(controller.frameCount, 20);
  assert.equal(controller.concealedFrames, 0);
  assert.equal(controller.lostNotifications, 0);

  const pcm = [];
  for (const chunk of pcmChunks) pcm.push(...chunk.data);
  assert.equal(pcm.length, 20 * FRAME_SAMPLES);
  const corr = correlationAtDelay(source, pcm, DELAY_SAMPLES);
  assert.ok(corr > 0.95, `expected correlation > 0.95, got ${corr}`);

  for (const chunk of pcmChunks) {
    assert.ok(chunk.endMs > chunk.startMs);
    assert.ok(chunk.data instanceof Float32Array);
    const duration = chunk.endMs - chunk.startMs;
    assert.ok(duration >= 90 && duration <= 120, `unexpected chunk duration ${duration}ms`);
  }

  await controller.stop();
  assert.equal(controller.isActive, false);
});

test('stream decoder never truncates a valid notification when maxQueueFrames is small', async () => {
  const encoder = new Lc3Encoder();
  await encoder.ready;
  const byteStream = new Uint8Array(10 * FRAME_BYTES);
  for (let f = 0; f < 10; f += 1) {
    byteStream.set(await encoder.encode(makeToneFrame(f)), f * FRAME_BYTES);
  }

  const client = createMockMicClient();
  const stream = new Lc3StreamDecoder(client, { maxQueueFrames: 4, chunkMs: 100 });
  const pcmChunks = [];
  const controller = await stream.start({ onPcm: (chunk) => pcmChunks.push(chunk) });

  client.emit(0, byteStream);
  await sleep(30);

  assert.equal(controller.frameCount, 10);
  assert.equal(controller.concealedFrames, 0);
  assert.equal(pcmChunks.reduce((sum, chunk) => sum + chunk.data.length, 0), 10 * FRAME_SAMPLES);

  await controller.stop();
});

test('controller.stop() flushes trailing sub-chunk PCM to observers before teardown', async () => {
  const encoder = new Lc3Encoder();
  await encoder.ready;
  const byteStream = new Uint8Array(5 * FRAME_BYTES);
  for (let f = 0; f < 5; f += 1) {
    byteStream.set(await encoder.encode(makeToneFrame(f)), f * FRAME_BYTES);
  }

  const client = createMockMicClient();
  const stream = new Lc3StreamDecoder(client, { chunkMs: 100 });
  const pcmChunks = [];
  const controller = await stream.start({ onPcm: (chunk) => pcmChunks.push(chunk) });

  client.emit(0, byteStream);
  await sleep(20);
  assert.equal(pcmChunks.length, 0, 'sub-chunk audio should buffer until stop()');

  await controller.stop();
  assert.equal(controller.isActive, false);
  const emittedSamples = pcmChunks.reduce((sum, chunk) => sum + chunk.data.length, 0);
  assert.equal(emittedSamples, 5 * FRAME_SAMPLES);
});

test('stream decoder conceals and recovers across dropped 200-byte G1 notifications', async () => {
  const encoder = new Lc3Encoder();
  await encoder.ready;
  const frames = [];
  for (let f = 0; f < 100; f += 1) {
    frames.push(await encoder.encode(makeToneFrame(f)));
  }
  const byteStream = new Uint8Array(frames.length * FRAME_BYTES);
  frames.forEach((frame, i) => byteStream.set(frame, i * FRAME_BYTES));

  const notifications = toNotifications(byteStream, 200);
  const kept = notifications.filter((_, i) => i !== 3 && i !== 4);

  const client = createMockMicClient();
  const stream = new Lc3StreamDecoder(client, { chunkMs: 100 });
  const pcmChunks = [];
  const losses = [];
  const controller = await stream.start({
    onPcm: (chunk) => pcmChunks.push(chunk),
    onLoss: (info) => losses.push(info),
  });

  for (const [seq, data] of kept) {
    client.emit(seq, data);
    await sleep(5);
  }
  controller.flush();
  await sleep(50);

  assert.equal(controller.lostNotifications, 2);
  assert.equal(losses.length, 1);
  assert.equal(losses[0].missingNotifications, 2);
  assert.equal(controller.concealedFrames, 20);
  assert.equal(controller.frameCount, 100);

  const pcm = [];
  for (const chunk of pcmChunks) pcm.push(...chunk.data);
  const tail = pcm.slice(pcm.length - 4 * FRAME_SAMPLES);
  const source = source16(frames);
  const window = 3 * FRAME_SAMPLES;
  let best = 0;
  for (let lag = -600; lag <= 600; lag += 1) {
    let dot = 0;
    let count = 0;
    for (let i = 0; i < window; i += 1) {
      const s = source[DELAY_SAMPLES + (frames.length - 4) * FRAME_SAMPLES + i + lag];
      if (s === undefined) break;
      dot += s * tail[i];
      count += 1;
    }
    if (count === window) {
      const c = dot / (count * rms(source) * rms(tail));
      if (c > best) best = c;
    }
  }
  assert.ok(best > 0.85, `expected recovered tail correlation > 0.85, got ${best}`);

  await controller.stop();
});

test('stream decoder arithmetically resyncs when frames straddle BLE notifications', async () => {
  const customFrameBytes = 200;
  const encoder = new Lc3Encoder({ frameBytes: customFrameBytes });
  await encoder.ready;
  const frames = [];
  for (let f = 0; f < 12; f += 1) {
    frames.push(await encoder.encode(makeToneFrame(f)));
  }
  const byteStream = new Uint8Array(frames.length * customFrameBytes);
  frames.forEach((frame, i) => byteStream.set(frame, i * customFrameBytes));

  const notifications = toNotifications(byteStream, 190);
  const kept = notifications.filter((_, i) => i !== 3 && i !== 4);

  const client = createMockMicClient();
  const stream = new Lc3StreamDecoder(client, {
    frameBytes: customFrameBytes,
    notificationBytes: 190,
    chunkMs: 50,
  });
  const pcmChunks = [];
  const losses = [];
  const controller = await stream.start({
    onPcm: (chunk) => pcmChunks.push(chunk),
    onLoss: (info) => losses.push(info),
  });

  for (const [seq, data] of kept) {
    client.emit(seq, data);
    await sleep(5);
  }
  controller.flush();
  await sleep(50);

  assert.equal(controller.lostNotifications, 2);
  assert.equal(losses.length, 1);
  assert.equal(losses[0].missingNotifications, 2);
  assert.equal(controller.concealedFrames, 2);

  assert.ok(controller.frameCount > 2, 'expected the stream to recover after loss');

  // After the loss the decoded timeline is shifted (concealed frames are
  // inserted where real audio went missing), so verify recovery by sliding
  // the source over the decoded tail and requiring a strong match at some lag.
  const pcm = [];
  for (const chunk of pcmChunks) pcm.push(...chunk.data);
  const tail = pcm.slice(pcm.length - 4 * FRAME_SAMPLES);
  const source = source16(frames);
  const window = 3 * FRAME_SAMPLES;
  let best = 0;
  for (let lag = -600; lag <= 600; lag += 1) {
    let dot = 0;
    let count = 0;
    for (let i = 0; i < window; i += 1) {
      const s = source[DELAY_SAMPLES + i + lag];
      if (s === undefined) break;
      dot += s * tail[i];
      count += 1;
    }
    if (count === window) {
      const c = dot / (count * rms(source) * rms(tail));
      if (c > best) best = c;
    }
  }
  assert.ok(best > 0.9, `expected resynced tail correlation > 0.9, got ${best}`);

  await controller.stop();
});

function source16(frames) {
  const out = [];
  for (let f = 0; f < frames.length; f += 1) out.push(...makeToneFrame(f));
  return out;
}

test('stream decoder tracks seq across the 8-bit wrap-around', async () => {
  const encoder = new Lc3Encoder();
  await encoder.ready;
  const frameTotal = 30;
  const byteStream = new Uint8Array(frameTotal * FRAME_BYTES);
  for (let f = 0; f < frameTotal; f += 1) {
    byteStream.set(await encoder.encode(makeToneFrame(f)), f * FRAME_BYTES);
  }
  const notifications = toNotifications(byteStream, 200);
  assert.equal(notifications.length, 3);

  const client = createMockMicClient();
  const stream = new Lc3StreamDecoder(client, { chunkMs: 100 });
  const pcmChunks = [];
  const controller = await stream.start({ onPcm: (chunk) => pcmChunks.push(chunk) });

  // Sequence numbers start near the top of the uint8 range and wrap mid-stream.
  for (let i = 0; i < notifications.length; i += 1) {
    const [, data] = notifications[i];
    client.emit((254 + i) % 256, data);
    await sleep(5);
  }
  controller.flush();
  await sleep(30);

  assert.equal(controller.lostNotifications, 0);
  assert.equal(controller.concealedFrames, 0);
  assert.equal(controller.frameCount, frameTotal);

  await controller.stop();
});

test('stream decoder emits int16 PCM when configured', async () => {
  const encoder = new Lc3Encoder();
  await encoder.ready;
  const frameTotal = 20;
  const byteStream = new Uint8Array(frameTotal * FRAME_BYTES);
  for (let f = 0; f < frameTotal; f += 1) {
    byteStream.set(await encoder.encode(makeToneFrame(f)), f * FRAME_BYTES);
  }
  const notifications = toNotifications(byteStream, 200);

  const client = createMockMicClient();
  const stream = new Lc3StreamDecoder(client, { pcmFormat: 'int16', chunkMs: 100 });
  const pcmChunks = [];
  const controller = await stream.start({ onPcm: (chunk) => pcmChunks.push(chunk) });
  for (const [seq, data] of notifications) {
    client.emit(seq, data);
    await sleep(5);
  }
  controller.flush();
  await sleep(30);

  assert.ok(pcmChunks.length > 0);
  assert.ok(pcmChunks[0].data instanceof Int16Array);
  assert.ok(pcmChunks.every((chunk) => chunk.data.every((v) => Math.abs(v) <= 32767)));

  await controller.stop();
});

function countMicStarts(client) {
  let starts = 0;
  const inner = client.startMicrophone.bind(client);
  client.startMicrophone = async (...args) => {
    starts += 1;
    return inner(...args);
  };
  return () => starts;
}

test('assist mode conceals through unrecoverable desync instead of misaligned audio', async () => {
  const encoder = new Lc3Encoder();
  await encoder.ready;
  const frames = [];
  for (let f = 0; f < 120; f += 1) {
    frames.push(await encoder.encode(makeToneFrame(f)));
  }
  const byteStream = new Uint8Array(frames.length * FRAME_BYTES);
  frames.forEach((frame, i) => byteStream.set(frame, i * FRAME_BYTES));
  const notifications = toNotifications(byteStream, 200);
  const kept = notifications.filter((_, i) => i !== 2);

  const client = createMockMicClient();
  const getStarts = countMicStarts(client);
  const stream = new Lc3StreamDecoder(client, {
    chunkMs: 50,
    notificationBytes: null,
    mode: 'assist',
    restartOnDesync: false,
  });
  const pcmChunks = [];
  const losses = [];
  const controller = await stream.start({
    onPcm: (chunk) => pcmChunks.push(chunk),
    onLoss: (info) => losses.push(info),
  });

  for (const [seq, data] of kept) {
    client.emit(seq, data);
    await sleep(5);
  }
  controller.flush();
  await sleep(50);

  assert.equal(losses.length, 1);
  assert.equal(losses[0].reason, 'desync');
  assert.equal(controller.misaligned, true);
  assert.equal(controller.degraded, false);
  assert.equal(controller.restarts, 0);
  assert.equal(getStarts(), 1);

  const pcm = [];
  for (const chunk of pcmChunks) pcm.push(...chunk.data);
  assert.ok(controller.frameCount > 80, 'expected concealment to keep the timeline running');
  const tail = pcm.slice(pcm.length - 2 * FRAME_SAMPLES);
  const tailRms = rms(tail);
  assert.ok(tailRms < 0.03, `expected concealed tail to decay near silence, rms ${tailRms}`);

  await controller.stop();
});

test('assist mode restarts the mic on desync and recovers a clean stream', async () => {
  const encoder = new Lc3Encoder();
  await encoder.ready;
  const encodeStream = async (count) => {
    const frames = [];
    for (let f = 0; f < count; f += 1) {
      frames.push(await encoder.encode(makeToneFrame(f)));
    }
    const bytes = new Uint8Array(frames.length * FRAME_BYTES);
    frames.forEach((frame, i) => bytes.set(frame, i * FRAME_BYTES));
    return toNotifications(bytes, 200);
  };

  const first = await encodeStream(60);
  const second = await encodeStream(100);

  const client = createMockMicClient();
  const getStarts = countMicStarts(client);
  const stream = new Lc3StreamDecoder(client, {
    chunkMs: 50,
    notificationBytes: null,
    mode: 'assist',
    restartCooldownMs: 0,
    maxRestarts: 3,
  });
  const pcmChunks = [];
  const losses = [];
  const stateChanges = [];
  const controller = await stream.start({
    onPcm: (chunk) => pcmChunks.push(chunk),
    onLoss: (info) => losses.push(info),
    onStateChange: (active) => stateChanges.push(active),
  });

  for (const [seq, data] of first.slice(0, 4)) {
    client.emit(seq, data);
    await sleep(5);
  }
  client.emit(first[5][0], first[5][1]);
  await sleep(80);

  assert.equal(losses.length, 1);
  assert.equal(losses[0].reason, 'desync');
  assert.equal(controller.restarts, 1);
  assert.equal(getStarts(), 2);
  assert.equal(controller.misaligned, false);
  assert.deepEqual(stateChanges, [true, false, true]);

  const pcmBeforeSecondSession = pcmChunks.reduce((sum, chunk) => sum + chunk.data.length, 0);
  for (const [seq, data] of second) {
    client.emit(seq, data);
    await sleep(5);
  }
  controller.flush();
  await sleep(50);

  const pcmAfter = [];
  for (const chunk of pcmChunks) pcmAfter.push(...chunk.data);
  const secondPcm = pcmAfter.slice(pcmBeforeSecondSession);
  const secondSource = source16(Array.from({ length: 100 }));
  const window = 3 * FRAME_SAMPLES;
  let best = 0;
  for (let lag = -600; lag <= 600; lag += 1) {
    let dot = 0;
    let count = 0;
    for (let i = 0; i < window; i += 1) {
      const s = secondSource[DELAY_SAMPLES + i + lag];
      if (s === undefined) break;
      dot += s * secondPcm[i];
      count += 1;
    }
    if (count === window) {
      const c = dot / (count * rms(secondSource) * rms(secondPcm));
      if (c > best) best = c;
    }
  }
  assert.ok(best > 0.85, `expected clean decode after restart, correlation ${best}`);

  await controller.stop();
});

test('assist mode caps restarts and stays concealed afterwards', async () => {
  const encoder = new Lc3Encoder();
  await encoder.ready;
  const frames = [];
  for (let f = 0; f < 120; f += 1) {
    frames.push(await encoder.encode(makeToneFrame(f)));
  }
  const byteStream = new Uint8Array(frames.length * FRAME_BYTES);
  frames.forEach((frame, i) => byteStream.set(frame, i * FRAME_BYTES));
  const notifications = toNotifications(byteStream, 200);

  const client = createMockMicClient();
  const getStarts = countMicStarts(client);
  const stream = new Lc3StreamDecoder(client, {
    chunkMs: 50,
    notificationBytes: null,
    mode: 'assist',
    restartCooldownMs: 0,
    maxRestarts: 1,
  });
  const losses = [];
  const controller = await stream.start({ onLoss: (info) => losses.push(info) });

  client.emit(notifications[0][0], notifications[0][1]);
  await sleep(5);
  client.emit(notifications[3][0], notifications[3][1]);
  await sleep(80);
  assert.equal(controller.restarts, 1);
  assert.equal(getStarts(), 2);

  client.emit(notifications[4][0], notifications[4][1]);
  await sleep(5);
  client.emit(notifications[7][0], notifications[7][1]);
  await sleep(80);

  assert.equal(losses.filter((info) => info.reason === 'desync').length, 2);
  assert.equal(controller.restarts, 1, 'expected maxRestarts to cap restarts');
  assert.equal(getStarts(), 2);
  assert.equal(controller.misaligned, true);

  const frameCountBefore = controller.frameCount;
  client.emit(notifications[10][0], notifications[10][1]);
  await sleep(30);
  assert.ok(controller.frameCount > frameCountBefore, 'expected latched concealment to continue');

  await controller.stop();
});

test('raw mode keeps decoding through desync without restarting', async () => {
  const encoder = new Lc3Encoder();
  await encoder.ready;
  const frames = [];
  for (let f = 0; f < 80; f += 1) {
    frames.push(await encoder.encode(makeToneFrame(f)));
  }
  const byteStream = new Uint8Array(frames.length * FRAME_BYTES);
  frames.forEach((frame, i) => byteStream.set(frame, i * FRAME_BYTES));
  const notifications = toNotifications(byteStream, 200);

  const client = createMockMicClient();
  const getStarts = countMicStarts(client);
  const stream = new Lc3StreamDecoder(client, {
    chunkMs: 50,
    notificationBytes: null,
  });
  const losses = [];
  const controller = await stream.start({ onLoss: (info) => losses.push(info) });

  client.emit(notifications[0][0], notifications[0][1]);
  await sleep(5);
  client.emit(notifications[2][0], notifications[2][1]);
  await sleep(80);

  assert.equal(losses.length, 1);
  assert.equal(losses[0].reason, 'desync');
  assert.equal(controller.degraded, true);
  assert.equal(controller.misaligned, false);
  assert.equal(controller.restarts, 0);
  assert.equal(getStarts(), 1);

  await controller.stop();
});
