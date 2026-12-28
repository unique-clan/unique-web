// Runs from demos that were recorded by players, for records that have no recording of the server
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { promisify } = require("util");
const run = promisify(require("child_process").execFile);
const config = require("./config");

const TICKS = 50;
const HIDDEN = 1 * TICKS; // how long the player may be out of sight
const FIELDS = 11;

/** All demos in the folder by the map they're on, in lower case. */
exports.list = function () {
    const demos = new Map();
    if (!fs.existsSync(config.demos)) return demos;
    for (const entry of fs.readdirSync(config.demos, { withFileTypes: true, recursive: true })) {
        if (!entry.isFile() || !/\.demo$/i.test(entry.name)) continue;
        const file = path.join(entry.parentPath ?? entry.path, entry.name);
        const { size, mtimeMs } = fs.statSync(file);
        const demo = { file, name: path.relative(config.demos, file).replaceAll("\\", "/"), tag: `${size}-${Math.round(mtimeMs)}`, map: "" };
        const fd = fs.openSync(file);
        try {
            const header = Buffer.alloc(176);
            fs.readSync(fd, header);
            if (header.toString("latin1", 0, 6) === "TWDEMO") demo.map = text(header, 72, 64);
        } finally {
            fs.closeSync(fd);
        }
        const key = demo.map.toLowerCase();
        demos.set(key, [...(demos.get(key) || []), demo]);
    }
    return demos;
};

function text(buffer, from, length) {
    return buffer.toString("utf8", from, from + length).split("\0")[0];
}

/** Writes the map that is in a demo to a file. Returns its SHA-256, and whether the demo has the map. */
function extractMap(demo, to) {
    const data = fs.readFileSync(demo.file);
    const size = data.readUInt32BE(136);
    const start = data[7] >= 6 ? 484 : data[7] >= 4 ? 436 : 176;
    const map = data.subarray(start, start + size);
    if (size && /^(DATA|ATAD)$/.test(map.toString("latin1", 0, 4))) {
        fs.writeFileSync(to, map);
        return { sha: crypto.createHash("sha256").update(map).digest("hex"), found: true };
    }
    return { sha: data[7] >= 6 ? data.toString("hex", 452, 484) : null, found: false };
}

async function convert(demo, temp, map) {
    const out = path.join(temp, "demo.bin");
    const tool = path.join(__dirname, "bin", "demo_preview" + (process.platform === "win32" ? ".exe" : ""));
    try {
        await run(tool, [demo.file, out, ...(map ? [map] : [])], { timeout: 10 * 60 * 1000 });
        const bin = fs.readFileSync(out);
        const rows = 4 + bin.readUInt32LE(0);
        return { bin, rows, head: JSON.parse(bin.toString("utf8", 4, rows)) };
    } catch (err) {
        throw new Error(String(err.stderr || err.message).trim());
    } finally {
        fs.rmSync(out, { force: true });
    }
}

/** Seconds from "1 minute(s) 57.50 second(s)" or "01:57.500" */
function seconds(time) {
    const words = time.match(/^\s*(?:(\d+) hour\(s\)\s*)?(\d+) minute\(s\)\s*(\d+(?:\.\d+)?) second\(s\)/);
    const digits = time.match(/^\s*(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)/);
    const [, h = 0, m, s] = words || digits || [];
    return s === undefined ? null : h * 3600 + m * 60 + +s;
}

/** Everyone who finished in a demo, with their time. */
exports.finishes = async function (demo, temp) {
    const { head } = await convert(demo, temp);
    const nameAt = new Map();
    const found = [];
    const changes = [...head.players];
    for (const [tick, type, cid, value] of head.messages) {
        while (changes.length && changes[0].tick <= tick) {
            const { info } = changes.shift();
            nameAt.set(info.cid, info.name);
        }
        if (type === "finish") found.push({ tick, cid, name: nameAt.get(cid), time: value / 1000 });
        const chat = type === "chat" && cid === -1 && value.match(/^(.+?) finished in:(.+)$/);
        const time = chat && seconds(chat[2]);
        if (!time) continue;
        for (const [id, name] of nameAt) if (name === chat[1]) found.push({ tick, cid: id, name, time });
    }
    return found.filter((f) => f.name);
};

/** The finish of a record among those of a demo. Older servers only told hundredths. */
exports.find = (finishes, record) =>
    finishes
        .filter((f) => f.name === record.Name && Math.abs(f.time - record.Time) < 0.0105)
        .sort((a, b) => Math.abs(a.time - record.Time) - Math.abs(b.time - record.Time))[0];

/** The viewer data of one run in a demo, only with the player themselves. */
exports.build = async function (demo, finish, record, temp, before, after) {
    const own = path.join(temp, "demo.map");
    const local = path.join(config.maps, record.Map + ".map");
    const { sha, found } = extractMap(demo, own);
    if (!found && !fs.existsSync(local)) throw new Error("the map is missing");
    const { bin, rows, head } = await convert(demo, temp, found ? own : local);
    const sameMap = !sha || (fs.existsSync(local) && crypto.createHash("sha256").update(fs.readFileSync(local)).digest("hex") === sha);

    const { tick: end, cid } = finish;
    const start = end - Math.round(record.Time * TICKS);
    const mine = head.tracks.filter((t) => t.cid === cid && t.to >= start - before && t.from <= end + after);
    let seen = start;
    for (const t of mine) {
        if (seen < end && t.from - seen > HIDDEN) break;
        seen = Math.max(seen, t.to);
    }
    if (end - seen > HIDDEN) throw new Error("the player isn't visible for the whole run");

    const from = Math.max(head.start, start - before, mine.find((t) => t.to >= start).from);
    const to = Math.min(head.end, end + after);
    const inside = (tick) => tick >= from && tick <= to;
    const parts = [];
    let offset = 0;
    const tracks = mine.flatMap((t) => {
        const [first, last] = [Math.max(t.from, from), Math.min(t.to, to)];
        if (first > last) return [];
        const at = rows + (t.offset + (first - t.from) * FIELDS) * 4;
        const part = bin.subarray(at, at + (last - first + 1) * FIELDS * 4);
        parts.push(part);
        offset += part.length / 4;
        return [{ cid, from: first, to: last, offset: offset - part.length / 4 }];
    });

    const place = (tick) => {
        const i = tracks.findIndex((t) => tick >= t.from - 2 && tick <= t.to + 2);
        if (i < 0) return null;
        const t = tracks[i];
        const row = (Math.min(t.to, Math.max(t.from, tick)) - t.from) * FIELDS * 4;
        return [parts[i].readInt32LE(row), parts[i].readInt32LE(row + 4)];
    };
    const near = (tick, x, y, limit) => {
        const at = place(tick);
        return Boolean(at) && Math.hypot(at[0] - x, at[1] - y) < limit;
    };
    const shots = head.shots
        .filter(([a, b, [laser, fired, x, y, fromX, fromY]]) => b >= from && a <= to && (laser ? near(fired, fromX, fromY, 80) : near(fired, x, y, 80)))
        .map(([a, b, shot]) => [Math.max(a, from), Math.min(b, to), shot]);
    // Explosions come at the end of a shot
    const hits = shots.filter(([, , s]) => !s[0]).map(([, b, [, fired, x, y, vx, vy]]) => ({ tick: b, x: x + (vx * (b - fired)) / 5, y: y + (vy * (b - fired)) / 5 }));
    const exploded = (tick, x, y) => hits.some((h) => Math.abs(h.tick - tick) <= 4 && Math.hypot(h.x - x, h.y - y) < 400);
    const events = head.events.filter(([tick, type, x, y, id]) => {
        if (!inside(tick)) return false;
        if (id !== undefined && id !== null) return id === cid;
        return near(tick, x, y, 100) || (["explosion", "star"].includes(type) && exploded(tick, x, y));
    });

    const timers = head.timer.filter(([tick]) => inside(tick));
    const info = head.players.filter((p) => p.info.cid === cid && p.tick <= to);
    const last = info.findLastIndex((p) => p.tick <= from);
    const result = {
        ...head,
        start: from,
        end: to,
        local: cid,
        tracks,
        players: info.slice(Math.max(0, last)).map((p) => ({ ...p, tick: Math.max(p.tick, from) })),
        shots,
        events,
        sounds: head.sounds.filter(([tick, id, x, y]) => inside(tick) && (near(tick, x, y, 100) || (id === 6 && exploded(tick, x, y)))),
        pickups: head.pickups.map(([type, subtype, x, y, gone]) => [type, subtype, x, y, gone.filter(([a, b]) => b >= from && a <= to)]),
        vitals: head.vitals.filter((v) => v[1] === cid && inside(v[0])),
        messages: [[end, "finish", cid, Math.round(record.Time * 1000)]],
        teams: [],
        timer: timers,
    };
    let json = Buffer.from(JSON.stringify(result));
    json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, " ")]);
    const size = Buffer.alloc(4);
    size.writeUInt32LE(json.length);
    return { bin: Buffer.concat([size, json, ...parts]), start, sameMap };
};
