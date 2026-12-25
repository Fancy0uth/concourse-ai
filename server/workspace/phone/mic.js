/* The caller AudioContext runs at 8 kHz. Send exactly 20 ms signed mono frames. */
class PhoneUplink extends AudioWorkletProcessor {
  constructor() {
    super();
    this.chunk = new Int16Array(160);
    this.index = 0;
  }
  process(inputs) {
    const mono = inputs[0]?.[0];
    if (!mono) return true;
    for (const sample of mono) {
      this.chunk[this.index++] = Math.round(Math.max(-1, Math.min(1, sample)) * 32767);
      if (this.index === 160) {
        this.port.postMessage(this.chunk.buffer, [this.chunk.buffer]);
        this.chunk = new Int16Array(160);
        this.index = 0;
      }
    }
    return true;
  }
}
registerProcessor('lx-phone', PhoneUplink);
