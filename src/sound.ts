// All sounds are synthesised with WebAudio: no assets, soft attacks, nothing startling.

const MASTER = 0.6;

interface Voice {
  out: GainNode;
  sources: AudioScheduledSourceNode[];
}

interface ToneOpts {
  type?: OscillatorType;
  to?: number; // glide target frequency
  attack?: number;
  lowpass?: number;
}

interface NoiseOpts {
  type?: BiquadFilterType;
  to?: number;
  q?: number;
  attack?: number;
}

export type Vehicle = 'roaz' | 'ziu' | 'liaz' | 'crafter' | 'kamaz';

interface Engine {
  out: GainNode; // overall level, faded out when the bus is switched
  sources: AudioScheduledSourceNode[];
  update(s: number, t: number): void; // s: speed 0..1, t: audio-clock now
}

export class Sound {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private noise!: AudioBuffer;
  private muted = false;
  private door: Voice | null = null;
  private engine: Engine | null = null;
  private vehicle: Vehicle = 'roaz';
  private nextClink = 0;

  unlock(): void {
    const session = (navigator as any).audioSession;
    if (session) session.type = 'playback';
    if (!this.ctx) this.init();
    const ctx = this.ctx;
    if (!ctx) return;
    // 'interrupted' is iOS-only and absent from the DOM typings, so test for "not running"
    if (ctx.state !== 'running') void ctx.resume().catch(() => {});
    // a silent one-sample source started inside the gesture unlocks older iOS
    const src = ctx.createBufferSource();
    src.buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
    src.connect(ctx.destination);
    src.onended = () => src.disconnect();
    src.start();
  }

  setMuted(m: boolean): void {
    this.muted = m;
    if (m) window.speechSynthesis?.cancel();
    if (this.ctx) this.master.gain.setTargetAtTime(m ? 0 : MASTER, this.ctx.currentTime, 0.03);
  }

  setVehicle(v: Vehicle): void {
    if (v === this.vehicle) return;
    this.vehicle = v;
    const old = this.engine;
    if (!old || !this.ctx) return;
    // fade the old engine out; the next setEngine fades the new one in
    this.engine = null;
    const t = this.ctx.currentTime;
    old.out.gain.setTargetAtTime(0, t, 0.08);
    old.sources[0].onended = () => old.out.disconnect();
    for (const s of old.sources) s.stop(t + 0.7);
  }

  doorOpen(): void {
    const v = this.newDoor();
    if (!v) return;
    if (this.vehicle === 'ziu') return this.electricDoor(v, 0.9, 95, 125);
    if (this.vehicle === 'kamaz') return this.electricDoor(v, 0.9, 150, 190);
    if (this.vehicle === 'liaz') return this.heavyDoor(v, 1.1, 0.6, 10, 0.55);
    if (this.vehicle === 'crafter') return this.slidingDoor(v, 0.4);
    this.hiss(v, 0, 0.9, 0.5, 2600, { to: 1100, q: 0.7, attack: 0.03 });
    this.hiss(v, 0, 0.7, 0.15, 5000, { type: 'highpass', attack: 0.04 });
    // leaves rattling in their guides
    for (let i = 0; i < 9; i++) {
      const at = 0.2 + i * 0.075 + Math.random() * 0.025;
      this.hiss(v, at, 0.05, 0.14, 500 + Math.random() * 500, { q: 4, attack: 0.004 });
    }
    this.thunk(v, 0.95, 0.35);
  }

  doorClose(): void {
    const v = this.newDoor();
    if (!v) return;
    if (this.vehicle === 'ziu') return this.electricDoor(v, 0.8, 120, 90);
    if (this.vehicle === 'kamaz') return this.electricDoor(v, 0.85, 185, 145);
    if (this.vehicle === 'liaz') return this.heavyDoor(v, 0.75, 0.48, 8, 0.75);
    if (this.vehicle === 'crafter') return this.slidingDoor(v, 0.75);
    this.hiss(v, 0, 0.55, 0.38, 2300, { to: 1200, q: 0.8, attack: 0.03 });
    for (let i = 0; i < 6; i++) {
      this.hiss(v, 0.25 + i * 0.09, 0.05, 0.1, 450 + Math.random() * 400, { q: 4, attack: 0.004 });
    }
    this.thunk(v, 0.85, 0.6);
  }

  doorChime(): void {
    for (let i = 0; i < 3; i++) this.tone(i * 0.32, 880, 0.2, 0.14, { attack: 0.02 });
  }

  stopChime(): void {
    this.tone(0, 659.25, 0.7, 0.2, { attack: 0.015 });
    this.tone(0.38, 523.25, 1.0, 0.2, { attack: 0.015 });
  }

  horn(): void {
    if (this.vehicle === 'ziu') {
      for (const f of [440, 554]) {
        const o: ToneOpts = { type: 'square', attack: 0.04, lowpass: 1800 };
        this.tone(0, f, 0.4, 0.055, o, undefined, true);
      }
      return;
    }
    if (this.vehicle === 'liaz') {
      // one low note; the slightly detuned partner makes it wobble like an old horn
      for (const [f, peak] of [[247, 0.13], [251, 0.07]]) {
        const o: ToneOpts = { type: 'sawtooth', attack: 0.05, lowpass: 1100 };
        this.tone(0, f, 0.55, peak, o, undefined, true);
      }
      return;
    }
    for (const f of [311, 392]) {
      const o: ToneOpts = { type: 'sawtooth', attack: 0.04, lowpass: 1400 };
      this.tone(0, f, 0.45, 0.1, o, undefined, true);
    }
  }

  nope(): void {
    this.tone(0, 330, 0.11, 0.09, { to: 290, attack: 0.015 });
    this.tone(0.15, 277, 0.14, 0.09, { to: 240, attack: 0.015 });
  }

  /** Pedestrian signal while somebody is crossing. */
  tick(): void {
    this.tone(0, 1250, 0.06, 0.05, { attack: 0.006 });
  }

  /** The way is free. */
  allClear(): void {
    this.tone(0, 523.25, 0.22, 0.15, { type: 'triangle', attack: 0.015 });
    this.tone(0.16, 783.99, 0.4, 0.15, { type: 'triangle', attack: 0.015 });
  }

  step(): void {
    const k = 0.85 + Math.random() * 0.3;
    this.hiss(null, 0, 0.09, 0.07, 380 * k, { type: 'lowpass', attack: 0.008 });
    this.tone(0, 110 * k, 0.08, 0.04, { to: 70 * k });
  }

  hello(): void {
    const f = 520 * (0.85 + Math.random() * 0.4);
    this.tone(0, f, 0.11, 0.13, { type: 'triangle', to: f * 1.35, attack: 0.015 });
    this.tone(0.13, f * 1.2, 0.17, 0.13, { type: 'triangle', to: f * 1.7, attack: 0.015 });
  }

  /** Any switch on the dashboard. */
  click(): void {
    this.hiss(null, 0, 0.04, 0.22, 2400, { q: 2.5, attack: 0.003 });
    this.tone(0, 190, 0.05, 0.08, { to: 120, attack: 0.003 });
  }

  /** The relay of the turn signals: tick when lit, tock when dark. */
  blink(lit: boolean): void {
    this.tone(0, lit ? 1050 : 760, 0.045, 0.07, { type: 'triangle', attack: 0.003 });
    this.hiss(null, 0, 0.03, 0.09, lit ? 3200 : 2200, { q: 3, attack: 0.002 });
  }

  splash(): void {
    this.hiss(null, 0, 0.5, 0.2, 2600, { to: 4200, q: 0.8, attack: 0.05 });
  }

  /** One pass of the wipers over the glass. */
  swish(up: boolean): void {
    this.hiss(null, 0, 0.5, 0.13, up ? 700 : 1100, { to: up ? 1100 : 700, q: 1.4, attack: 0.15 });
  }

  brakeHiss(): void {
    this.hiss(null, 0, 0.35, 0.2, 4200, { to: 3000, q: 0.9, attack: 0.02 });
  }

  setEngine(speed01: number): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const e = this.engine ?? (this.engine = this.startEngine(ctx));
    e.update(Math.min(1, Math.max(0, speed01 || 0)), ctx.currentTime);
  }

  say(text: string): void {
    const synth = window.speechSynthesis;
    if (!this.ctx || this.muted || !synth || document.hidden) return;
    const voices = synth.getVoices();
    const ru = voices.find((v) => /^ru([-_]|$)/i.test(v.lang));
    if (voices.length && !ru) return;
    synth.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'ru-RU';
    if (ru) u.voice = ru;
    u.rate = 0.9;
    u.pitch = 1.1;
    synth.speak(u);
  }

  private init(): void {
    const AC: typeof AudioContext | undefined =
      window.AudioContext ?? (window as any).webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    this.ctx = ctx;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -18;
    comp.ratio.value = 4;
    comp.connect(ctx.destination);
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : MASTER;
    this.master.connect(comp);
    this.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const data = this.noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    window.speechSynthesis?.getVoices(); // triggers voice loading
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        window.speechSynthesis?.cancel();
        void ctx.suspend().catch(() => {});
      } else {
        void ctx.resume().catch(() => {});
      }
    });
  }

  /** Fade out whatever the door was doing and open a fresh bus for the new door sound. */
  private newDoor(): Voice | null {
    const ctx = this.ready();
    if (!ctx) return null;
    const old = this.door;
    if (old) {
      const t = ctx.currentTime;
      old.out.gain.setTargetAtTime(0, t, 0.02);
      for (const s of old.sources) s.stop(t + 0.1); // also cancels not-yet-started parts
    }
    const out = ctx.createGain();
    out.connect(this.master);
    return (this.door = { out, sources: [] });
  }

  private ready(): AudioContext | null {
    // never queue sounds on a stopped clock: they would all burst out on resume
    const ctx = this.ctx;
    if (!ctx || this.muted || document.hidden || ctx.state === 'closed') return null;
    return ctx;
  }

  /** ZiU-9: an electric motor drives the folding leaves, ending in a soft clack. */
  private electricDoor(v: Voice, dur: number, from: number, to: number): void {
    const buzz: ToneOpts = { type: 'sawtooth', to, attack: 0.06, lowpass: 900 };
    this.tone(0, from, dur, 0.07, buzz, v, true);
    this.tone(0, from * 4.1, dur, 0.02, { type: 'triangle', to: to * 4.1, attack: 0.08 }, v, true);
    for (let i = 0; i < 6; i++) {
      const at = 0.15 + i * (dur / 9) + Math.random() * 0.03;
      this.hiss(v, at, 0.05, 0.1, 600 + Math.random() * 500, { q: 4, attack: 0.004 });
    }
    this.tone(dur, 170, 0.14, 0.12, { to: 90 }, v);
    this.hiss(v, dur, 0.07, 0.14, 900, { q: 2, attack: 0.005 });
  }

  /** LiAZ-677: a loud pneumatic sigh, clattering leaves and a heavy slam. */
  /** A van door: the latch clicks, rollers run along the rail, then it stops with a thud. */
  private slidingDoor(v: Voice, slam: number): void {
    this.hiss(v, 0, 0.05, 0.3, 1500, { q: 2, attack: 0.003 });
    this.hiss(v, 0.1, 0.85, 0.42, 260, { to: 520, q: 1.2, attack: 0.15 });
    this.hiss(v, 0.1, 0.85, 0.1, 1900, { to: 2600, q: 1.5, attack: 0.2 });
    this.thunk(v, 0.93, slam);
  }

  private heavyDoor(v: Voice, dur: number, air: number, rattles: number, slam: number): void {
    this.hiss(v, 0, dur, air, 2200, { to: 800, q: 0.6, attack: 0.03 });
    this.hiss(v, 0, dur * 0.8, air * 0.3, 4500, { type: 'highpass', attack: 0.04 });
    for (let i = 0; i < rattles; i++) {
      const at = 0.18 + i * ((dur - 0.25) / rattles) + Math.random() * 0.025;
      this.hiss(v, at, 0.06, 0.16, 380 + Math.random() * 450, { q: 4, attack: 0.004 });
    }
    this.thunk(v, dur - 0.05, slam);
  }

  /** The LiAZ crate of bottles: sparse glassy tinkles, only while rolling. */
  private clink(s: number, t: number): void {
    if (s < 0.05) {
      this.nextClink = t + 0.4;
      return;
    }
    if (t < this.nextClink) return;
    // scheduled from "now", so a pause can never leave a backlog
    this.nextClink = t + (1.9 - 1.3 * s) * (0.5 + Math.random());
    const n = 1 + Math.floor(Math.random() * 3);
    for (let i = 0; i < n; i++) {
      const at = i * (0.05 + Math.random() * 0.04);
      const f = 1900 + Math.random() * 1700;
      this.tone(at, f, 0.12, 0.018, { attack: 0.004 });
      this.tone(at, f * 1.47, 0.07, 0.007, { attack: 0.004 });
    }
  }

  private thunk(v: Voice, at: number, peak: number): void {
    this.tone(at, 105, 0.22, peak, { to: 48 }, v);
    this.hiss(v, at, 0.12, peak * 0.7, 320, { type: 'lowpass', attack: 0.006 });
  }

  private tone(
    at: number,
    freq: number,
    dur: number,
    peak: number,
    o: ToneOpts = {},
    v?: Voice,
    sustain = false,
  ): void {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime + at;
    const osc = ctx.createOscillator();
    osc.type = o.type ?? 'sine';
    osc.frequency.setValueAtTime(freq, t);
    if (o.to) osc.frequency.exponentialRampToValueAtTime(o.to, t + dur);
    let filter: BiquadFilterNode | undefined;
    if (o.lowpass) {
      filter = ctx.createBiquadFilter();
      filter.frequency.value = o.lowpass;
    }
    this.play(osc, filter, t, dur, peak, o.attack ?? 0.01, sustain, v);
  }

  private hiss(
    v: Voice | null,
    at: number,
    dur: number,
    peak: number,
    freq: number,
    o: NoiseOpts = {},
  ): void {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime + at;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = o.type ?? 'bandpass';
    filter.frequency.setValueAtTime(freq, t);
    if (o.to) filter.frequency.exponentialRampToValueAtTime(o.to, t + dur);
    filter.Q.value = o.q ?? 0.7;
    this.play(src, filter, t, dur, peak, o.attack ?? 0.01, false, v ?? undefined);
  }

  /** Envelope, routing, scheduling and cleanup of a one-shot source. */
  private play(
    src: AudioScheduledSourceNode,
    filter: BiquadFilterNode | undefined,
    t: number,
    dur: number,
    peak: number,
    attack: number,
    sustain: boolean,
    v: Voice | undefined,
  ): void {
    const gain = this.ctx!.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(peak, t + attack);
    if (sustain) gain.gain.setValueAtTime(peak, t + dur - 0.08);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    if (filter) src.connect(filter).connect(gain);
    else src.connect(gain);
    gain.connect(v ? v.out : this.master);
    v?.sources.push(src);
    src.onended = () => {
      src.disconnect();
      filter?.disconnect();
      gain.disconnect();
      if (!v) return;
      v.sources.splice(v.sources.indexOf(src), 1);
      if (!v.sources.length) v.out.disconnect();
    };
    src.start(t);
    src.stop(t + dur + 0.02);
  }

  private startEngine(ctx: AudioContext): Engine {
    return this.vehicle === 'ziu' || this.vehicle === 'kamaz' ? this.startMotor(ctx) : this.startPiston(ctx);
  }

  private gainNode(ctx: AudioContext, value: number, to: AudioNode): GainNode {
    const g = ctx.createGain();
    g.gain.value = value;
    g.connect(to);
    return g;
  }

  private osc(ctx: AudioContext, type: OscillatorType, freq: number, to: AudioNode): OscillatorNode {
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.value = freq;
    o.connect(to);
    return o;
  }

  private lowpass(ctx: AudioContext, freq: number, to: AudioNode): BiquadFilterNode {
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = freq;
    f.connect(to);
    return f;
  }

  private loopNoise(ctx: AudioContext, to: AudioNode): AudioBufferSourceNode {
    const n = ctx.createBufferSource();
    n.buffer = this.noise;
    n.loop = true;
    n.connect(to);
    return n;
  }

  /** RoAZ diesel, or the LiAZ petrol V8: lower, softer and burbling. */
  private startPiston(ctx: AudioContext): Engine {
    const liaz = this.vehicle === 'liaz';
    const base = liaz ? 34 : 42;
    const ratio = liaz ? 2.02 : 1.51;
    const chug = liaz ? 7 : 11;
    const gain = this.gainNode(ctx, 0, this.master);
    // the LFO throbs the level, which gives the engine its chug
    const throb = this.gainNode(ctx, 0.75, gain);
    const depth = ctx.createGain();
    depth.gain.value = 0.25;
    depth.connect(throb.gain);
    const lfo = this.osc(ctx, 'sine', chug, depth);
    const filter = this.lowpass(ctx, liaz ? 180 : 220, throb);
    const oscA = this.osc(ctx, 'sawtooth', base, filter);
    const mixB = this.gainNode(ctx, liaz ? 0.5 : 0.35, filter);
    const oscB = this.osc(ctx, liaz ? 'triangle' : 'square', base * ratio, mixB);
    const noiseFilter = this.lowpass(ctx, 160, throb);
    const sources: AudioScheduledSourceNode[] = [lfo, oscA, oscB, this.loopNoise(ctx, noiseFilter)];
    // a second, unrelated wobble makes the V8 burble unevenly
    const lfo2 = liaz ? this.osc(ctx, 'sine', 3.3, this.gainNode(ctx, 0.6, depth)) : null;
    if (lfo2) sources.push(lfo2);
    for (const s of sources) s.start();
    const update = (s: number, t: number): void => {
      const f = base + (liaz ? 40 : 48) * s;
      oscA.frequency.setTargetAtTime(f, t, 0.2);
      oscB.frequency.setTargetAtTime(f * ratio, t, 0.2);
      lfo.frequency.setTargetAtTime(chug + (liaz ? 10 : 16) * s, t, 0.2);
      lfo2?.frequency.setTargetAtTime(3.3 + 4 * s, t, 0.2);
      filter.frequency.setTargetAtTime(liaz ? 180 + 380 * s : 220 + 500 * s, t, 0.2);
      noiseFilter.frequency.setTargetAtTime(160 + (liaz ? 350 : 500) * s, t, 0.2);
      gain.gain.setTargetAtTime(0.07 + (liaz ? 0.09 : 0.11) * s, t, 0.25);
      if (liaz) this.clink(s, t);
    };
    return { out: gain, sources, update };
  }

  /** ZiU-9 trolleybus: faint converter hum, traction-motor gear whine and tyres. */
  private startMotor(ctx: AudioContext): Engine {
    const out = this.gainNode(ctx, 0, this.master);
    const hum = this.gainNode(ctx, 0.006, out);
    const whine = this.gainNode(ctx, 0, out);
    const soft = this.lowpass(ctx, 1300, whine);
    const ratios = [1, 2, 3.02];
    const gears = ratios.map((r, i) =>
      this.osc(ctx, i ? 'sine' : 'triangle', 110 * r, this.gainNode(ctx, [1, 0.3, 0.12][i], soft)),
    );
    const tyres = this.gainNode(ctx, 0, out);
    const road = this.lowpass(ctx, 200, tyres);
    const sources = [this.osc(ctx, 'sine', 100, hum), ...gears, this.loopNoise(ctx, road)];
    for (const s of sources) s.start();
    const update = (s: number, t: number): void => {
      const f = 110 + 410 * s;
      gears.forEach((o, i) => o.frequency.setTargetAtTime(f * ratios[i], t, 0.2));
      // the motor is silent at a standstill and comes in quickly once rolling
      whine.gain.setTargetAtTime(Math.min(1, s * 6) * (0.04 + 0.025 * s), t, 0.2);
      road.frequency.setTargetAtTime(200 + 450 * s, t, 0.2);
      tyres.gain.setTargetAtTime(0.08 * s, t, 0.25);
      out.gain.setTargetAtTime(1, t, 0.25);
    };
    return { out, sources, update };
  }
}
