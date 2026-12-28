import workerSource from 'virtual:worker';

const TIMEOUT = 4000;

// Only one request can be in flight. Discard events from superseded workers.
export class Runner {
  constructor(callbacks) {
    this.callbacks = callbacks;
    this.worker = null;
    this.playing = true;
    this.ready = false;
    this.timer = null;
    this.elapsed = 0;
    this.lastTick = null;
    this.mouse = { x: 0, y: 0, down: false };
  }

  setPlaying(playing) {
    this.playing = playing;
    this.lastTick = null;
  }

  resetClock() {
    this.elapsed = 0;
    this.lastTick = null;
  }

  load(bytes, debug) {
    this.stop();
    this.lastTick = null;
    const url = URL.createObjectURL(new Blob([workerSource], { type: 'text/javascript' }));
    try {
      const worker = new Worker(url);
      this.worker = worker;
      worker.onmessage = ({ data }) => {
        if (worker !== this.worker) return;
        clearTimeout(this.timer);
        this.timer = null;
        if (data.prints.length) this.callbacks.onPrints(data.prints);
        if (data.type === 'error') {
          this.fail(data);
        } else if (data.type === 'ready') {
          this.ready = data.hasFrame;
          this.callbacks.onReady(data);
          if (!data.hasFrame) this.stop();
        } else {
          this.callbacks.onFrame(data);
        }
      };
      worker.onerror = (event) => {
        if (worker === this.worker) this.fail({ message: event.message || 'worker failed' });
      };
      this.request({ type: 'load', bytes, debug });
    } catch (err) {
      this.fail({ message: err.message });
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  stop() {
    clearTimeout(this.timer);
    this.timer = null;
    this.worker?.terminate();
    this.worker = null;
    this.ready = false;
  }

  fail(error) {
    this.stop();
    this.callbacks.onError(error);
  }

  request(message) {
    this.worker.postMessage(message);
    this.timer = setTimeout(() => this.fail({ message: 'No response for 4 seconds. Check for an infinite loop.' }), TIMEOUT);
  }

  tick() {
    if (!this.playing || !this.ready || this.timer !== null) return;
    const now = performance.now();
    if (this.lastTick !== null) this.elapsed += (now - this.lastTick) / 1000;
    this.lastTick = now;
    this.request({ type: 'frame', t: this.elapsed, mx: this.mouse.x, my: this.mouse.y, down: this.mouse.down });
  }
}
