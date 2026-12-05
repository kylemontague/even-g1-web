#!/usr/bin/env node
/**
 * Analyses a captured G1 microphone `.lc3` file (raw concatenated `0xF1`
 * payloads, as exported by the demo) and reports the LC3 stream parameters
 * that best explain it.
 *
 * For each candidate configuration the probe decodes the whole capture with
 * a persistent decoder and scores the result:
 *   - valid ratio   : fraction of frames liblc3 decodes without PLC. A
 *                     correct configuration should decode ~100% clean.
 *   - saturation    : fraction of samples at or near full scale. Garbage
 *                     decodes tend to slam the rails; speech should not.
 *   - zero-crossing : apparent frequency of the decoded signal. Speech sits
 *                     in a band; nonsense decodes tend to be extreme.
 *
 * The scan also tries every start offset within one frame, so a capture
 * whose recording did not begin exactly on a frame boundary still resolves.
 *
 * Usage:
 *   npm run build          # builds dist/
 *   node scripts/analyze-lc3-capture.mjs <capture.lc3> [more.lc3 ...]
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { Lc3Decoder } from '../dist/lc3/index.js';

const SAMPLE_RATES = [8000, 16000, 24000, 32000, 48000];
const FRAME_DURATIONS = [7500, 10000];
const FRAME_BYTES = [20, 40, 60, 80, 100, 200];

function decodeAll(byteStream, { sampleRateHz, frameDurationUs, frameBytes, startOffset }) {
  const frameCount = Math.floor((byteStream.length - startOffset) / frameBytes);
  const decoder = new Lc3Decoder({ sampleRateHz, frameDurationUs, frameBytes });
  return decoder.ready.then(async () => {
    const pcm = [];
    for (let f = 0; f < frameCount; f += 1) {
      const start = startOffset + f * frameBytes;
      const { samples } = await decoder.decode(byteStream.subarray(start, start + frameBytes));
      pcm.push(...samples);
    }
    return { pcm, sampleRateHz };
  });
}

function writeWav(path, floatSamples, sampleRateHz) {
  const int16 = new Int16Array(floatSamples.length);
  for (let i = 0; i < floatSamples.length; i += 1) {
    int16[i] = Math.round(Math.max(-1, Math.min(1, floatSamples[i])) * 32767);
  }
  const header = Buffer.alloc(44);
  const dataBytes = int16.length * 2;
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRateHz, 24);
  header.writeUInt32LE(sampleRateHz * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(dataBytes, 40);
  writeFileSync(path, Buffer.concat([header, Buffer.from(int16.buffer)]));
}

function analyze(byteStream, { sampleRateHz, frameDurationUs, frameBytes, startOffset }) {
  const frameCount = Math.floor((byteStream.length - startOffset) / frameBytes);
  if (frameCount < 4) return null;

  const decoder = new Lc3Decoder({ sampleRateHz, frameDurationUs, frameBytes });
  return decoder.ready.then(() => {
    let valid = 0;
    let plc = 0;
    let invalid = 0;
    let samples = 0;
    let saturated = 0;
    let energy = 0;
    let crossings = 0;
    let previous = 0;
    const rmsPerFrame = [];

    return (async () => {
      for (let f = 0; f < frameCount; f += 1) {
        const start = startOffset + f * frameBytes;
        const { status, samples: pcm } = await decoder.decode(
          byteStream.subarray(start, start + frameBytes),
        );
        if (status === 0) valid += 1;
        else if (status === 1) plc += 1;
        else invalid += 1;
        for (let i = 0; i < pcm.length; i += 1) {
          const v = pcm[i];
          energy += v * v;
          if (Math.abs(v) > 0.985) saturated += 1;
          if ((v >= 0 && previous < 0) || (v < 0 && previous >= 0)) crossings += 1;
          previous = v;
        }
        rmsPerFrame.push(Math.sqrt(pcm.reduce((s, x) => s + x * x, 0) / pcm.length));
        samples += pcm.length;
      }

      const rms = Math.sqrt(energy / samples);
      const zcrHz = (crossings / samples / 2) * sampleRateHz;
      const saturation = saturated / samples;
      const validRatio = valid / frameCount;

      // Speech-like: mostly clean decodes, real signal energy, little
      // clipping, believable pitch content, and frame-to-frame energy
      // variation (not constant noise). Wrong-parameter decodes are often
      // still "valid" to liblc3 but produce near-silence, so the energy
      // term is what actually discriminates configurations.
      const rmsMean = rmsPerFrame.reduce((s, x) => s + x, 0) / rmsPerFrame.length;
      const rmsStd = Math.sqrt(
        rmsPerFrame.reduce((s, x) => s + (x - rmsMean) ** 2, 0) / rmsPerFrame.length,
      );
      const variability = rmsMean > 0 ? Math.min(1, rmsStd / rmsMean) : 0;
      const zcrScore = zcrHz >= 300 && zcrHz <= 4000 ? 1 : 0;
      const clipScore = 1 - Math.min(1, saturation * 20);
      const energyScore = Math.min(1, rms / 0.02);
      const score =
        validRatio * 100 +
        energyScore * 25 +
        variability * 10 +
        zcrScore * 5 +
        clipScore * 5 -
        invalid * 10;

      return {
        sampleRateHz,
        frameDurationUs,
        frameBytes,
        startOffset,
        frameCount,
        validRatio,
        plc,
        invalid,
        rms,
        saturation,
        zcrHz,
        variability,
        score,
        durationSec: samples / sampleRateHz,
      };
    })();
  });
}

async function main() {
  const rawArgs = process.argv.slice(2);
  const scanAllOffsets = rawArgs.includes('--scan-offsets');
  const files = rawArgs.filter((arg) => !arg.startsWith('--'));
  if (files.length === 0) {
    console.error('Usage: node scripts/analyze-lc3-capture.mjs [--scan-offsets] <capture.lc3> [more.lc3 ...]');
    process.exit(1);
  }

  for (const file of files) {
    const byteStream = new Uint8Array(readFileSync(file));
    console.log(`\n=== ${file} (${byteStream.length} bytes) ===`);

    const candidates = [];
    for (const sampleRateHz of SAMPLE_RATES) {
      for (const frameDurationUs of FRAME_DURATIONS) {
        for (const frameBytes of FRAME_BYTES) {
          const result = await analyze(byteStream, {
            sampleRateHz,
            frameDurationUs,
            frameBytes,
            startOffset: 0,
          });
          if (result) candidates.push(result);
        }
      }
    }

    const hasStrongAlignedMatch = candidates.some(
      (candidate) => candidate.validRatio >= 0.98 && candidate.rms >= 0.005,
    );
    if (scanAllOffsets || !hasStrongAlignedMatch) {
      const offsetProbeBytes = byteStream.subarray(0, Math.min(byteStream.length, 4000));
      for (const sampleRateHz of SAMPLE_RATES) {
        for (const frameDurationUs of FRAME_DURATIONS) {
          for (const frameBytes of FRAME_BYTES) {
            for (let startOffset = 1; startOffset < frameBytes; startOffset += 1) {
              const result = await analyze(offsetProbeBytes, {
                sampleRateHz,
                frameDurationUs,
                frameBytes,
                startOffset,
              });
              if (result) candidates.push(result);
            }
          }
        }
      }
    }

    candidates.sort((a, b) => b.score - a.score);
    const top = candidates.slice(0, 5);
    for (const c of top) {
      console.log(
        [
          `score ${c.score.toFixed(1).padStart(7)}`,
          `sr ${String(c.sampleRateHz).padStart(5)}`,
          `dt ${String(c.frameDurationUs / 1000) + 'ms'}`,
          `frame ${c.frameBytes}B`,
          `offset ${c.startOffset}`,
          `valid ${(c.validRatio * 100).toFixed(1)}%`,
          `plc ${c.plc}`,
          `bad ${c.invalid}`,
          `rms ${c.rms.toFixed(3)}`,
          `clip ${(c.saturation * 100).toFixed(2)}%`,
          `var ${c.variability.toFixed(2)}`,
          `zcr ${Math.round(c.zcrHz)}Hz`,
        ].join('  '),
      );
    }

    const best = top[0];
    if (best) {
      const fullFrameCount = Math.floor((byteStream.length - best.startOffset) / best.frameBytes);
      const fullDurationSec = (fullFrameCount * Math.round((best.sampleRateHz * best.frameDurationUs) / 1_000_000)) / best.sampleRateHz;
      const margin = top[0].score - (top[1]?.score ?? 0);
      const uniqueCleanWinner = best.validRatio === 1 && (top[1]?.validRatio ?? 0) < 1;
      const ambiguous = !uniqueCleanWinner && margin < 2.5;
      console.log(
        `\nRecommended config:\n` +
          `{ sampleRateHz: ${best.sampleRateHz}, frameDurationUs: ${best.frameDurationUs}, ` +
          `frameBytes: ${best.frameBytes}, startOffset: ${best.startOffset} }\n` +
          `Decoded duration: ~${fullDurationSec.toFixed(1)}s across ${fullFrameCount} frames.` +
          (ambiguous
            ? `
Note: the top candidates are statistically close (${margin.toFixed(1)} points apart).
Some LC3 configurations decode each other's bitstreams cleanly, so statistics
alone cannot fully separate them. WAV files of the top candidates were written
next to the capture — listen to them and pick the one that sounds like real
speech rather than pitched/slowed noise.`
            : ''),
      );

      for (const candidate of top.slice(0, ambiguous ? 3 : 1)) {
        const { pcm } = await decodeAll(byteStream, candidate);
        const wavPath = `${file}.${candidate.sampleRateHz}hz-${candidate.frameDurationUs}us-${candidate.frameBytes}B-offset${candidate.startOffset}.wav`;
        writeWav(wavPath, pcm, candidate.sampleRateHz);
        console.log(`Wrote ${wavPath}`);
      }
      if (best.validRatio < 0.9) {
        console.log(
          'Warning: valid decode ratio is low — the capture may not be a raw ' +
            'concatenation of 0xF1 payloads, or the frame size assumption is wrong.',
        );
      }
    } else {
      console.log('Capture too short to analyse (need at least 4 frames per candidate).');
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
