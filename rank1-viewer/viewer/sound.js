// Sounds of the game.

import { request } from './render.js';

const TICKS = 50, RANGE = 1500; // farthest distance a sound is heard from, as in the game
const CHAT_SERVER = 32, CHAT_CLIENT = 33;

let loading = null;
const load = () => loading ??= (async () => {
  const res = await request('/rank1/assets/sounds.bin');
  if (!res.ok) throw new Error(await res.text());
  const data = await res.arrayBuffer(), size = new DataView(data).getUint32(0, true), sets = new Map();
  let offset = 4 + size;
  for (const [id, sampleRate, channels, frames] of JSON.parse(new TextDecoder().decode(new Uint8Array(data, 4, size)))) {
    const samples = new Int16Array(data, offset, frames * channels), buffer = new AudioBuffer({ length: frames, numberOfChannels: channels, sampleRate });
    for (let c = 0; c < channels; c++) buffer.getChannelData(c).set(Float32Array.from({ length: frames }, (_, i) => samples[i * channels + c] / 32768));
    offset += samples.byteLength;
    sets.set(id, [...(sets.get(id) || []), buffer]);
  }
  return sets;
})().catch(err => { loading = null; throw err; });

// Everything that is heard after one tick and up to another
// `only` leaves out what other players did
function cues(scene, from, to, { chat, only }) {
  const inside = list => scene.between(list, 'tick', from, to).filter(e => e.tick > from);
  const list = inside(scene.sounds).filter(s => only === undefined || s.owner === undefined || s.owner === only);
  if (chat) for (const m of inside(scene.messages)) if (m.type === 'chat') list.push({ tick: m.tick, id: m.cid >= 0 ? CHAT_CLIENT : CHAT_SERVER });
  return list;
}

// Volume left and right. Sounds without a position are the same everywhere.
function volumes(cue, camera) {
  if (cue.x === undefined) return [1, 1];
  const dx = cue.x - camera.x, near = Math.max(0, 1 - Math.hypot(dx, cue.y - camera.y) / RANGE) ** 2, side = 1 - Math.min(1, Math.abs(dx) / RANGE);
  return dx > 0 ? [near * side, near] : [near, near * side];
}

function start(context, target, sets, cue, camera, when = 0, offset = 0) {
  const set = sets.get(cue.id), [left, right] = volumes(cue, camera);
  if (!set || left + right < .002) return null;
  // The same one each time a moment is played
  const source = new AudioBufferSourceNode(context, { buffer: set[(cue.tick * 7 + (cue.x || 0) & 0xffff) % set.length] });
  const merger = new ChannelMergerNode(context, { numberOfInputs: 2 });
  [left, right].forEach((gain, i) => source.connect(new GainNode(context, { gain })).connect(merger, 0, i));
  merger.connect(target);
  source.start(when, offset);
  return { source, merger };
}

/** Plays sounds right away. */
export class Speaker {
  constructor() {
    this.context = new AudioContext({ latencyHint: 'interactive' });
    this.gain = new GainNode(this.context, { gain: 0 });
    this.gain.connect(this.context.destination);
    this.playing = new Set();
  }

  async load() { this.sets = await load(); }
  set volume(v) { this.gain.gain.value = v; }

  play(scene, from, to, camera, options) {
    if (!this.sets || this.context.state !== 'running') return;
    for (const cue of cues(scene, from, to, options)) {
      const voice = start(this.context, this.gain, this.sets, cue, camera);
      if (!voice) continue;
      this.playing.add(voice);
      voice.source.onended = () => { voice.merger.disconnect(); this.playing.delete(voice); };
    }
  }

  stop() { for (const v of this.playing) v.source.stop(); }
  pause(on) { (on ? this.context.suspend() : this.context.resume()).catch(() => {}); }
  close() { this.context.close().catch(() => {}); }
}
