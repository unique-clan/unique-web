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

function unpack(bin) {
    const rows = 4 + bin.readUInt32LE(0);
    return { bin, rows, head: JSON.parse(bin.toString("utf8", 4, rows)) };
}

function pack(head, parts) {
    const json = Buffer.from(JSON.stringify(head));
    const padding = Buffer.alloc((4 - (json.length % 4)) % 4, " ");
    const size = Buffer.alloc(4);
    size.writeUInt32LE(json.length + padding.length);
    return Buffer.concat([size, json, padding, ...parts]);
}

/** Whoever holds the record carries the blue flag, during the whole run if they held it before. */
exports.addRecordFlag = function (bin, from) {
    const { head, rows } = unpack(bin);
    return pack({ ...head, carried: [[1, from, head.end]] }, [bin.subarray(rows)]);
};

async function convert(demo, temp, map) {
    const out = path.join(temp, "demo.bin");
    const tool = path.join(__dirname, "bin", "demo_preview" + (process.platform === "win32" ? ".exe" : ""));
    try {
        await run(tool, [demo.file, out, ...(map ? [map] : [])], { timeout: 10 * 60 * 1000 });
        return unpack(fs.readFileSync(out));
    } catch (err) {
        const reason = String(err.stderr || err.message).trim();
        if (map && reason.includes("map can't be read")) return convert(demo, temp);
        throw new Error(reason);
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
    const readNames = (tick) => {
        while (changes.length && changes[0].tick <= tick) {
            const { info } = changes.shift();
            // Some servers put the time in front of the name
            if (!nameAt.has(info.cid) || !/^\d+:\d\d\.\d+ /.test(info.name)) nameAt.set(info.cid, info.name);
        }
    };
    for (const [tick, type, cid, value] of head.messages) {
        readNames(tick);
        if (type === "finish") found.push({ tick, cid, name: nameAt.get(cid), time: value / 1000 });
        const chat = type === "chat" && cid === -1 && value.match(/^(.+?) finished in:(.+)$/);
        const time = chat && seconds(chat[2]);
        if (!time) continue;
        for (const [id, name] of nameAt) if (name === chat[1]) found.push({ tick, cid: id, name, time });
    }
    // Some demos stop right before the finish
    readNames(head.end);
    const started = head.timer.at(-1)?.[1];
    const cut = Number.isInteger(started) && !found.some((f) => f.cid === head.local && f.tick > started);
    if (cut) found.push({ tick: head.end, cid: head.local, name: nameAt.get(head.local), started });
    return found.filter((f) => f.name);
};

/** The finish of a record among those of a demo. Older servers only told hundredths. */
exports.find = (finishes, record) =>
    finishes
        .map((f) => (f.time === undefined && Math.abs(f.tick - f.started - record.Time * TICKS) <= 3 ? { ...f, time: record.Time } : f))
        .filter((f) => f.name === record.Name && Math.abs(f.time - record.Time) < 0.0105)
        .sort((a, b) => Math.abs(a.time - record.Time) - Math.abs(b.time - record.Time))[0];

/** The viewer data of one run in a demo, only with the player themselves. */
exports.build = async function (demo, finish, record, temp, before, after) {
    const embedded = path.join(temp, "demo.map");
    const local = path.join(config.maps, record.Map + ".map");
    const { sha, found } = extractMap(demo, embedded);
    if (!found && !fs.existsSync(local)) throw new Error("the map is missing");
    const { bin, rows, head } = await convert(demo, temp, found ? embedded : local);
    const sameMap = !sha || (fs.existsSync(local) && crypto.createHash("sha256").update(fs.readFileSync(local)).digest("hex") === sha);

    const { cid, started } = finish;
    const cut = started !== undefined;
    // The last ticks of a demo can be without the player
    const last = Math.max(...head.tracks.filter((t) => t.cid === cid).map((t) => t.to));
    const stop = head.end - last <= 4 ? last : head.end;
    const end = Math.min(finish.tick, stop);
    const start = started ?? finish.tick - Math.round(record.Time * TICKS);
    const mine = head.tracks.filter((t) => t.cid === cid && t.to >= start - before && t.from <= end + after);
    let seen = start;
    for (const t of mine) {
        if (seen < end && t.from - seen > HIDDEN) break;
        seen = Math.max(seen, t.to);
    }
    if (end - seen > HIDDEN || (cut && stop > last)) throw new Error("the player isn't visible for the whole run");

    const from = Math.max(head.start, start - before, mine.find((t) => t.to >= start).from);
    const to = Math.min(stop, end + after);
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

    // Also before the part that is shown, a grenade may be from there
    const all = head.tracks.filter((t) => t.cid === cid);
    const place = (tick) => {
        const t = all.find((k) => tick >= k.from - 2 && tick <= k.to + 2);
        if (!t) return null;
        const row = rows + (t.offset + (Math.min(t.to, Math.max(t.from, tick)) - t.from) * FIELDS) * 4;
        const [x, y, vx, vy] = [0, 4, 8, 12].map((at) => bin.readInt32LE(row + at));
        return [x, y, Math.hypot(vx, vy) / 256];
    };
    // A demo tells things some ticks late
    const alone = head.tracks.every((t) => t.cid === cid || t.from > to || t.to < from);
    const near = (tick, x, y, limit) => {
        const at = place(tick);
        return alone || Boolean(at) && Math.hypot(at[0] - x, at[1] - y) < limit + 4 * at[2];
    };
    const [curve, speed] = head.tuning?.[2] ?? [700, 100000];
    const landing = ([, last, [, fired, x, y, vx, vy]]) => {
        const way = ((last - fired) * speed) / 100 / TICKS;
        return { tick: last, x: x + (vx / 100) * way, y: y + (vy / 100) * way + (curve / 1e6) * way * way };
    };
    // When a shot was in the air before the demo starts, only its end can tell whose it was
    const own = (shot, fired, x, y) => near(fired, x, y, 80) || near(fired - 2, x, y, 80) || (fired < head.start && near(shot[1], landing(shot).x, landing(shot).y, 200));
    const shots = head.shots
        .filter((shot) => {
            const [a, b, [laser, fired, x, y, fromX, fromY]] = shot;
            return b >= from && a <= to && (laser ? near(fired, fromX, fromY, 80) : own(shot, fired, x, y));
        })
        .map(([a, b, shot]) => [Math.max(a, from), Math.min(b, to), shot]);
    // Explosions come at the end of a shot
    const hits = shots.filter(([, , s]) => !s[0]).map(landing);
    const exploded = (tick, x, y) => hits.some((h) => Math.abs(h.tick - tick) <= 4 && Math.hypot(h.x - x, h.y - y) < 200);
    const events = head.events.filter(([tick, type, x, y, id]) => {
        if (!inside(tick)) return false;
        if (id !== undefined && id !== null) return id === cid;
        return near(tick, x, y, 100) || (["explosion", "star"].includes(type) && exploded(tick, x, y));
    });

    const carried = [];
    const stands = [];
    for (const [team, x, y, a, b] of head.flags) {
        if (b < from || a > to) continue;
        if (x % 32 === 16 && y % 32 === 16) stands.push([team, x, y, a, b]);
        else if (place(a) && Math.hypot(place(a)[0] - x, place(a)[1] - y) < 60 + 2 * place(a)[2]) {
            const known = carried.findLast((c) => c[0] === team && a - c[2] <= TICKS / 2);
            if (known) known[2] = b + 1;
            else carried.push([team, a, b + 1]);
        }
    }

    const timers = head.timer.filter(([tick]) => inside(tick));
    const info = head.players.filter((p) => p.info.cid === cid && p.tick <= to);
    const current = info.findLastIndex((p) => p.tick <= from);
    const result = {
        ...head,
        start: from,
        end: to,
        local: cid,
        tracks,
        players: info.slice(Math.max(0, current)).map((p) => ({ ...p, tick: Math.max(p.tick, from) })),
        shots,
        events,
        sounds: head.sounds.filter(([tick, id, x, y]) => inside(tick) && (near(tick, x, y, 100) || (id === 6 && exploded(tick, x, y)))),
        pickups: head.pickups.map(([type, subtype, x, y, gone]) => [type, subtype, x, y, gone.filter(([a, b]) => b >= from && a <= to)]),
        vitals: head.vitals.filter((v) => v[1] === cid && inside(v[0])),
        messages: [[end, "finish", cid, Math.round(record.Time * 1000)]],
        teams: [],
        timer: timers,
        flags: stands,
        carried,
    };
    return { bin: pack(result, parts), start, end, sameMap };
};
