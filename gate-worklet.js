class GateProcessor extends AudioWorkletProcessor {
  constructor(options){
    super();
    const opts = options.processorOptions || {};
    this.envelope = 0;
    this.threshold = opts.threshold ?? -45;
    this.enabled = opts.enabled ?? true;
    this.attack = 0.006;
    this.release = 0.18;
    this.port.onmessage = (e) => {
      if (e.data.threshold !== undefined) this.threshold = e.data.threshold;
      if (e.data.enabled !== undefined) this.enabled = e.data.enabled;
    };
  }
  process(inputs, outputs){
    const input = inputs[0];
    const output = outputs[0];
    if (!input || !input[0] || !output[0]) return true;
    const inCh = input[0];
    const outCh = output[0];
    const sr = sampleRate;
    const aCoef = Math.exp(-1/(sr*this.attack));
    const rCoef = Math.exp(-1/(sr*this.release));
    const thLin = Math.pow(10, this.threshold/20);
    for (let i=0;i<inCh.length;i++){
      const s = inCh[i];
      const rect = Math.abs(s);
      const coef = rect > this.envelope ? aCoef : rCoef;
      this.envelope = coef*this.envelope + (1-coef)*rect;
      let gain = 1;
      if (this.enabled && thLin > 0){
        const ratio = this.envelope/thLin;
        gain = ratio < 1 ? Math.max(0, ratio*ratio) : 1;
      }
      outCh[i] = s * gain;
    }
    return true;
  }
}
registerProcessor('gate-processor', GateProcessor);
