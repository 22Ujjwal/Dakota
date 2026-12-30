// Resamples the microphone to 16 kHz and posts 512-sample frames.
class Capture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.step = sampleRate / 16000;
    this.pos = 0; this.acc = 0; this.n = 0;
    this.frame = new Float32Array(512); this.i = 0;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let k = 0; k < ch.length; k++) {
      // box filter over each output period: cheap anti-aliasing, good enough for speech
      this.acc += ch[k]; this.n++; this.pos++;
      if (this.pos >= this.step) {
        this.pos -= this.step;
        this.frame[this.i++] = this.acc / this.n;
        this.acc = 0; this.n = 0;
        if (this.i === 512) {
          this.port.postMessage(this.frame, [this.frame.buffer]);
          this.frame = new Float32Array(512); this.i = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('dakota-capture', Capture);
