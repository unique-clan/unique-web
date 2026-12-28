// Shows the rank 1 run of a map in place of its screenshot. Everything is loaded once someone presses play.

import { Renderer, Scene, parseMap, request } from "./render.js";
import { Speaker } from "./sound.js";

const TICKS = 50;
const SPEEDS = [1, 2, 4, 0.25, 0.5];
const svg = (d, solid) => `<svg viewBox="0 0 20 20" aria-hidden="true"${solid ? ' class="solid"' : ""}><path d="${d}"/></svg>`;
const ICONS = {
    play: svg("M6 3.5v13l10.500-6.500z", true),
    pause: svg("M5 4h3.600v12H5zM11.400 4H15v12h-3.600z", true),
    keys: svg("M2.500 5.500h15v9h-15zM5.500 8.500h.01M8.500 8.500h.01M11.500 8.500h.01M14.500 8.500h.01M6.500 11.700h7"),
    flag: svg("M5 17.500v-15M5 3.500h10l-2.500 3.500 2.500 3.500H5"),
    muted: svg("M3 7.500v5h3.500L11 16.500v-13L6.500 7.500zM14 8l4 4M18 8l-4 4"),
    sound: svg("M3 7.500v5h3.500L11 16.500v-13L6.500 7.500zM13.500 7.500a3.500 3.500 0 010 5M15.800 5a7 7 0 010 10"),
    full: svg("M3 7.500V3h4.500M12.500 3H17v4.500M17 12.500V17h-4.500M7.500 17H3v-4.500"),
};

const FLAG = "rank1-flag";
function savedFlag() {
    try {
        return localStorage.getItem(FLAG) !== "off";
    } catch {
        return true;
    }
}

const VOLUME = "rank1-volume";
function savedVolume() {
    try {
        const volume = Number(localStorage.getItem(VOLUME));
        return volume > 0 && volume <= 100 ? volume : 60;
    } catch {
        return 60;
    }
}

const pad = (n, length) => String(n).padStart(length, "0");
const clock = (ms, digits) => `${pad(Math.floor(ms / 60000), 2)}:${pad(Math.floor(ms / 1000) % 60, 2)}.${pad(Math.floor(ms % 1000), 3).slice(0, digits)}`;

class Viewer {
    constructor(button) {
        const { run, map, cid, start, finish, time, name } = button.dataset;
        Object.assign(this, { button, run, map, name, cid: +cid, start: +start, finish: +finish, time: +time });
        Object.assign(this, { t: 0, from: 0, to: 1, playing: false, speed: 1, keys: false, flag: "flag" in button.dataset && (!("flagButton" in button.dataset) || savedFlag()), sound: false, volume: savedVolume() });
        const control = (id, label, icon) => `<button type="button" data-id="${id}" aria-label="${label}" title="${label}">${icon}</button>`;
        const root = (this.root = document.createElement("div"));
        root.className = "shot rank1";
        root.innerHTML = `<div class="stage" data-id="stage"><canvas data-id="gl"></canvas><canvas data-id="text"></canvas></div>
            <div class="note" data-id="note" role="status">Loading…</div>
            <div class="hint" data-id="hint" hidden>The map was changed after this run</div>
            <div class="controls" data-id="controls" hidden>${control("play", "Play", ICONS.play)}<span class="clock" data-id="clock"></span>
            <div class="line" data-id="line" role="slider" tabindex="0" aria-label="Position"><div class="done" data-id="done"></div><div data-id="marks"></div><div class="knob" data-id="knob"></div></div>
            <button type="button" class="speed" data-id="speed" title="Speed" aria-label="Speed">1×</button>${"keys" in button.dataset ? control("keys", "Pressed keys", ICONS.keys) : ""}${"flagButton" in button.dataset ? control("flag", "Flag of the record holder", ICONS.flag) : ""}${control("sound", "Sound", ICONS.muted)}
            <input class="volume" type="range" min="0" max="100" value="0" data-id="volume" aria-label="Volume" title="Volume">${control("full", "Full screen", ICONS.full)}</div>`;
        root.tabIndex = -1;
        this.at = Object.fromEntries([...root.querySelectorAll("[data-id]")].map((e) => [e.dataset.id, e]));
        button.replaceWith(root);
        root.focus({ preventScroll: true });
        this.load().catch((err) => {
            console.error(err);
            this.at.note.textContent = err.message.startsWith("This browser") ? err.message : "The run could not be loaded. Try to reload the page.";
        });
    }

    async load() {
        const get = async (url) => {
            const res = await request(url);
            if (!res.ok) throw new Error(`${url}: ${res.status}`);
            return res.arrayBuffer();
        };
        this.renderer = new Renderer(this.at.gl);
        const [data, map] = await Promise.all([get(this.run), get(this.map).then(parseMap).catch((err) => console.error(err)), this.renderer.loadGraphics()]);
        const scene = new Scene(data);
        await Promise.all([map && this.renderer.loadMap(map), this.renderer.loadSkins(scene.skins)]);
        this.scene = scene;
        [this.from, this.to] = [scene.start, scene.end];
        this.t = this.from;
        const place = (tick) => ((tick - this.from) / (this.to - this.from)) * 100;
        this.at.marks.innerHTML = [this.start, this.finish].map((tick) => `<div class="mark" style="left: ${place(tick)}%"></div>`).join("");
        this.at.line.setAttribute("aria-valuemin", 0);
        this.at.line.setAttribute("aria-valuemax", Math.round((this.to - this.from) / TICKS));
        this.at.note.hidden = true;
        this.at.controls.hidden = false;
        if (!map) this.at.hint.textContent = "The map could not be loaded";
        this.at.hint.hidden = Boolean(map) && !("changed" in this.button.dataset);
        this.listen();
        this.play(true);
        requestAnimationFrame((now) => this.step(now));
    }

    listen() {
        const { at, root } = this;
        at.play.onclick = at.stage.onclick = () => this.play(!this.playing);
        at.speed.onclick = () => this.setSpeed(SPEEDS[(SPEEDS.indexOf(this.speed) + 1) % SPEEDS.length]);
        if (at.keys) at.keys.onclick = () => at.keys.setAttribute("aria-pressed", (this.keys = !this.keys));
        if (at.flag) {
            at.flag.hidden = !this.scene.carried.some((f) => f.from < this.finish);
            at.flag.setAttribute("aria-pressed", this.flag);
            at.flag.onclick = () => this.setFlag(!this.flag);
        }
        at.sound.onclick = () => this.setSound(!this.sound);
        at.volume.oninput = () => this.setVolume(Number(at.volume.value));
        at.full.onclick = () => (document.fullscreenElement ? document.exitFullscreen() : root.requestFullscreen?.().catch(() => {}));
        if (!root.requestFullscreen) at.full.hidden = true;

        const seek = (e) => {
            const box = at.line.getBoundingClientRect();
            this.seek(this.from + ((e.clientX - box.left) / box.width) * (this.to - this.from));
        };
        let held = false;
        at.line.onpointerdown = (e) => {
            held = this.playing ? "playing" : "paused";
            at.line.setPointerCapture(e.pointerId);
            this.play(false);
            seek(e);
        };
        at.line.onpointermove = (e) => held && seek(e);
        at.line.onpointerup = at.line.onpointercancel = () => {
            if (held === "playing") this.play(true);
            held = false;
        };

        root.addEventListener("pointermove", () => this.wake());
        root.addEventListener("pointerdown", () => this.wake());
        root.addEventListener("pointerleave", () => this.rest());
        root.addEventListener("keydown", (e) => {
            if (e.ctrlKey || e.metaKey || e.altKey) return;
            if (e.target === at.volume && e.key.startsWith("Arrow")) return this.wake();
            const actions = {
                " ": () => this.play(!this.playing),
                ArrowLeft: () => this.seek(this.t - 2 * TICKS),
                ArrowRight: () => this.seek(this.t + 2 * TICKS),
                ",": () => (this.play(false), this.seek(Math.ceil(this.t - 1e-6) - 1)),
                ".": () => (this.play(false), this.seek(Math.floor(this.t + 1e-6) + 1)),
                k: () => at.keys?.click(),
                m: () => at.sound.click(),
                f: () => at.full.click(),
            };
            // Space presses the focused button
            const action = e.key === " " && e.target.matches("button") ? null : actions[e.key];
            this.wake();
            if (!action) return;
            e.preventDefault();
            action();
        });
        new ResizeObserver(() => this.fit()).observe(root);
        this.fit();
    }

    fit() {
        for (const canvas of [this.at.gl, this.at.text]) {
            canvas.width = Math.max(2, Math.round(this.root.clientWidth * devicePixelRatio));
            canvas.height = Math.max(2, Math.round(this.root.clientHeight * devicePixelRatio));
        }
        this.draw();
    }

    wake() {
        this.root.classList.remove("is-idle");
        clearTimeout(this.sleep);
        this.sleep = setTimeout(() => this.rest(), 1500);
    }

    rest() {
        if (this.playing && !this.at.controls.querySelector(":focus-visible")) this.root.classList.add("is-idle");
    }

    play(on) {
        if (on && this.t >= this.to) this.t = this.from;
        this.playing = on;
        this.at.play.innerHTML = on ? ICONS.pause : ICONS.play;
        this.at.play.title = on ? "Pause" : "Play";
        this.at.play.setAttribute("aria-label", this.at.play.title);
        this.speaker?.pause(!on);
        this.wake();
    }

    seek(t) {
        this.t = Math.min(this.to, Math.max(this.from, t));
        this.speaker?.stop();
    }

    setSpeed(speed) {
        this.speed = speed;
        this.at.speed.textContent = speed + "×";
    }

    setFlag(on) {
        this.flag = on;
        this.at.flag.setAttribute("aria-pressed", on);
        try {
            localStorage.setItem(FLAG, on ? "on" : "off");
        } catch {}
    }

    setVolume(volume) {
        if (volume > 0) {
            this.volume = volume;
            try {
                localStorage.setItem(VOLUME, volume);
            } catch {}
        }
        if (this.sound !== volume > 0) return this.setSound(volume > 0);
        this.showVolume();
    }

    showVolume() {
        const volume = this.sound ? this.volume : 0;
        this.at.volume.value = volume;
        this.at.volume.style.setProperty("--volume", volume + "%");
        if (this.speaker) this.speaker.volume = (this.volume / 100) ** 2;
    }

    async setSound(on) {
        this.sound = on;
        this.showVolume();
        this.at.sound.innerHTML = on ? ICONS.sound : ICONS.muted;
        this.at.sound.setAttribute("aria-pressed", on);
        if (!on) return this.speaker?.stop();
        try {
            this.speaker ||= new Speaker();
            this.showVolume();
            this.speaker.pause(!this.playing);
            await this.speaker.load();
        } catch (err) {
            console.error(err);
            this.setSound(false);
        }
    }

    step(now) {
        requestAnimationFrame((next) => this.step(next));
        const passed = Math.min(0.25, (now - (this.last || now)) / 1000);
        this.last = now;
        if (this.playing) {
            const before = this.t;
            this.t = Math.min(this.to, before + passed * TICKS * this.speed);
            if (this.sound) this.speaker?.play(this.scene, before, this.t, this.camera(), { chat: false });
            if (this.t >= this.to) this.play(false);
        }
        // Nothing changes while it's paused
        const shown = [this.t, this.keys, this.flag, this.root.classList.contains("is-idle")].join();
        if (shown !== this.shown) this.draw();
        this.shown = shown;
    }

    camera() {
        const { x, y } = this.scene.position(this.cid, this.t) || { x: 0, y: 0 };
        return { x, y, zoom: 1 };
    }

    raceTime() {
        if (this.t < this.start) return 0;
        return this.t >= this.finish ? this.time * 1000 : Math.min(((this.t - this.start) * 1000) / TICKS, this.time * 1000);
    }

    draw() {
        const { at, t } = this;
        const camera = this.camera();
        this.renderer.render(this.scene, t, camera, { cid: this.cid, cursor: "cursor" in this.button.dataset, flag: this.flag, vitals: true });
        this.drawText(camera);
        const place = ((t - this.from) / (this.to - this.from)) * 100 + "%";
        at.done.style.width = at.knob.style.left = place;
        at.clock.textContent = clock(Math.round(this.raceTime()), 2);
        at.line.setAttribute("aria-valuenow", Math.round((t - this.from) / TICKS));
        at.line.setAttribute("aria-valuetext", at.clock.textContent);
    }

    drawText(camera) {
        const canvas = this.at.text;
        const c = canvas.getContext("2d");
        const { width: W, height: H } = canvas;
        const u = Math.min(H / 720, W / 800);
        const font = (this.font ||= getComputedStyle(document.body).fontFamily);
        const write = (text, x, y, size) => {
            c.font = `${size}px ${font}`;
            c.textAlign = "center";
            c.lineJoin = "round";
            c.lineWidth = size / 6;
            c.strokeStyle = "#0009";
            c.strokeText(text, x, y);
            c.fillStyle = "#fff";
            c.fillText(text, x, y);
        };
        c.clearRect(0, 0, W, H);
        const p = this.scene.character(this.cid, this.t);
        if (p) {
            const [x, y, w, h] = this.renderer.gameView(camera, W / H);
            write(this.name, ((p.x - x) / w) * W, ((p.y - 42 - y) / h) * H, Math.max(11 * devicePixelRatio, 24 * u));
        }
        if (this.t >= this.start) write(clock(Math.round(this.raceTime()), this.t >= this.finish ? 3 : 2), W / 2, 30 * u + 14 * devicePixelRatio, Math.max(16 * devicePixelRatio, 36 * u));
        if (this.keys && p) this.drawKeys(c, p, W, H, font);
    }

    drawKeys(c, p, W, H, font) {
        const k = devicePixelRatio;
        const keys = [
            ["Left", p.dir < 0],
            ["Right", p.dir > 0],
            ["Jump", p.jump],
            ["Hook", p.hooking],
            ["Fire", this.t - p.attack >= 0 && this.t - p.attack < 5],
        ];
        const x = W / 2 - 125 * k;
        const y = W < 460 * k ? 30 * k : H - (this.root.classList.contains("is-idle") ? 38 : 86) * k;
        const box = (left, top, width, height, color) => {
            c.fillStyle = color;
            c.beginPath();
            c.roundRect(left, top, width, height, 6 * k);
            c.fill();
        };
        box(x, y, 250 * k, 30 * k, "rgba(18, 18, 20, 0.72)");
        c.font = `500 ${12 * k}px ${font}`;
        c.textAlign = "center";
        keys.forEach(([label, on], i) => {
            if (on) box(x + (i * 50 + 3) * k, y + 3 * k, 44 * k, 24 * k, "#f0a020");
            c.fillStyle = on ? "#1d1d1b" : "#fff";
            c.fillText(label, x + (i * 50 + 25) * k, y + 19 * k);
        });
    }
}

const button = document.querySelector(".rank1-start");
button.addEventListener("click", () => new Viewer(button));
