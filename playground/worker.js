// A fresh worker owns one program. Keep its debug map for every frame.
import { load, describeError } from '../src/host/runtime.js';

let program;
let debug;
let prints = [];
let printSize = 0;

function record(line) {
  if (printSize >= 65536 || prints.length >= 600) return;
  const text = line.slice(0, 65536 - printSize);
  printSize += text.length;
  prints.push(text);
  if (printSize >= 65536 || prints.length === 600) prints.push('Output limit reached for this frame.');
}

function send(message, draw = false) {
  const transfers = [];
  if (draw) {
    const { width, height } = program;
    Object.assign(message, { width, height });
    if (width && height) {
      if (width > 16384 || height > 16384 || width * height > 16777216) {
        throw new Error('Playground limit is 16 megapixels and 16384 pixels per side');
      }
      message.pixels = program.pixels().slice();
      transfers.push(message.pixels.buffer);
    }
  }
  self.postMessage({ ...message, prints }, transfers);
  prints = [];
  printSize = 0;
}

self.onmessage = ({ data }) => {
  try {
    if (data.type === 'load') {
      debug = data.debug;
      program = load(data.bytes, { onPrint: record });
      program.start();
      send({ type: 'ready', hasFrame: program.hasFrame }, true);
    } else if (data.type === 'frame' && program?.hasFrame) {
      program.setMouse(data.mx, data.my, data.down);
      const start = performance.now();
      program.frame(data.t);
      send({ type: 'frame', ms: performance.now() - start }, true);
    }
  } catch (err) {
    send({ type: 'error', ...describeError(err, debug) });
  }
};
