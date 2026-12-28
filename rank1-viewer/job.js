// Keeps the recording and the viewer data of every map's rank 1 up to date. Runs once and exits.
//
//     node rank1-viewer/job.js             what has changed since the last time
//     node rank1-viewer/job.js --rebuild   all viewer data again, from the kept recordings

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { promisify } = require("util");
const { pipeline } = require("stream/promises");
const run = promisify(require("child_process").execFile);
const config = require("./config");
const demos = require("./demos");
const recordings = require("./recordings");
const sql = require("../app/sql");

const TICKS = 50;
const DAY = 24 * 60 * 60 * 1000;
const BEFORE = 5 * TICKS; // shown before the start line and after the finish
const AFTER = 2 * TICKS;
const WORKERS = 2;
const VERSION = 3; // another number makes all runs again

// The same time can be there more than once, the oldest one is the record
const recordsQuery =
    "SELECT r.Map, r.Name, r.Time, UNIX_TIMESTAMP(r.Timestamp) AS At, r.GameId FROM record_race r " +
    "JOIN (SELECT Map, MIN(Time) AS Time FROM record_race GROUP BY Map) b ON r.Map = b.Map AND r.Time = b.Time " +
    "JOIN record_maps m ON r.Map = m.Map ORDER BY r.Map, r.Timestamp;";

const historyQuery = "SELECT Map, Name, Time, UNIX_TIMESTAMP(Timestamp) AS At FROM cache_records;";

const tool = (name, args) =>
    run(path.join(__dirname, "bin", name + (process.platform === "win32" ? ".exe" : "")), args, {
        maxBuffer: 256 * 1024 * 1024,
        timeout: 10 * 60 * 1000,
    });
const archiveFile = (gameId) => path.join(config.archive, gameId + ".teehistorian.br");
const runFile = (key) => path.join(config.runs, key + ".bin.gz");
const keyOf = (r) => crypto.createHash("sha1").update([r.Map, r.Name, r.Time, r.GameId].join("\n")).digest("hex").slice(0, 20);

let state;
function save() {
    fs.writeFileSync(config.state + ".new", JSON.stringify(state, null, 1));
    fs.renameSync(config.state + ".new", config.state);
}

async function compress(from, to) {
    const params = {
        [zlib.constants.BROTLI_PARAM_QUALITY]: 9,
        [zlib.constants.BROTLI_PARAM_LGWIN]: 24,
    };
    await pipeline(fs.createReadStream(from), zlib.createBrotliCompress({ params }), fs.createWriteStream(to + ".new"));
    fs.renameSync(to + ".new", to);
}

// Recordings start with an ID and then the server's settings as JSON
function readHeader(file) {
    const fd = fs.openSync(file);
    try {
        const start = Buffer.alloc(1024 * 1024);
        const size = fs.readSync(fd, start);
        const end = start.indexOf(0, 16);
        if (end < 0 || end >= size) throw new Error("The recording has no header");
        return JSON.parse(start.toString("utf8", 16, end));
    } finally {
        fs.closeSync(fd);
    }
}

/** The finish of a record in a recording, or undefined. */
async function findFinish(record, file, header) {
    const started = Date.parse(header.start_time.replace(/([+-]\d\d)(\d\d)$/, "$1:$2")) / 1000;
    const { stdout } = await tool("teehistorian_finishes", [file]);
    return stdout
        .split("\n")
        .filter(Boolean)
        .map((line) => {
            const [tick, cid, ticks, name] = line.split("\t");
            return { tick: +tick, cid: +cid, ticks: +ticks, name, off: Math.abs(started + tick / TICKS - record.At) };
        })
        // Long runs are a few ticks off, so there it takes the finish at that very moment
        .filter((f) => {
            const off = Math.abs(f.ticks / TICKS - record.Time);
            return (off < 0.045 && f.name === record.Name) || (off < 0.25 && f.off < 3);
        })
        .sort((a, b) => (b.name === record.Name) - (a.name === record.Name) || a.off - b.off)[0];
}

/**
 * Takes the pressed keys and the cursor out of the viewer data unless they are shown, so that nobody can read them
 * from it. Without the keys, jump isn't drawn at all, left and right only while a tee turns around, so they stay just
 * for those ticks. Of the cursor only the direction stays, which is where the tee looks.
 */
function removeInput(bin) {
    const rows = 4 + bin.readUInt32LE(0);
    const { fields, tracks } = JSON.parse(bin.toString("utf8", 4, rows));
    for (const { from, to, offset } of tracks) {
        for (let tick = from; tick <= to; tick++) {
            const row = rows + (offset + (tick - from) * fields) * 4;
            const next = tick < to ? row + fields * 4 : row;
            if (!config.keys) {
                const state = bin.readInt32LE(row + 16);
                const direction = (state & 3) - 1;
                const turning = [row, next].some((at) => direction * bin.readInt32LE(at + 8) < 0);
                bin.writeInt32LE((state & ~15) | (turning ? state & 3 : 1), row + 16);
            }
            if (!config.cursor) {
                const [x, y] = [36, 40].map((at) => bin.readInt32LE(row + at));
                const far = Math.hypot(x, y) || 1;
                bin.writeInt32LE(Math.round((x / far) * 1000), row + 36);
                bin.writeInt32LE(Math.round((y / far) * 1000), row + 40);
            }
        }
    }
    return bin;
}

/**
 * Writes the viewer data of a record and returns what the website needs to know about it.
 * Nothing is written while the record is too new to be shown, only its recording is checked.
 */
async function build(record, file, temp, due) {
    const header = readHeader(file);
    if (header.map_name !== record.Map) throw new Error(`The recording is of the map ${header.map_name}`);
    const finish = await findFinish(record, file, header);
    if (!finish) return null;
    const entry = { key: keyOf(record), name: record.Name, time: record.Time, gameId: record.GameId };
    if (!due) return { ...entry, waiting: true };
    const start = finish.tick - finish.ticks;
    const [demo, bin, times] = ["demo", "bin", "times"].map((ending) => path.join(temp, "run." + ending));
    fs.writeFileSync(times, `${finish.tick} ${finish.cid} ${Math.round(record.Time * 1000)}\n`);
    await tool("teehistorian2demo", [
        "--maps", config.maps, "--times", times, "--alone", "--from-respawn",
        "--follow-cid", String(finish.cid), "--follow-tick", String(finish.tick),
        "--start-tick", String(Math.max(0, start - BEFORE)), "--end-tick", String(finish.tick + AFTER),
        file, demo,
    ]);
    await tool("demo_preview", [demo, bin]);
    const shown = demos.addRecordFlag(fs.readFileSync(bin), record.heldBefore ? 0 : finish.tick + 1);
    fs.writeFileSync(runFile(entry.key), await promisify(zlib.gzip)(removeInput(shown), { level: 9 }));

    const map = path.join(config.maps, record.Map + ".map");
    const played = fs.existsSync(map) && crypto.createHash("sha256").update(fs.readFileSync(map)).digest("hex") === header.map_sha256;
    return { ...entry, cid: finish.cid, start, finish: finish.tick, sameMap: played, version: VERSION, cursor: config.cursor, keys: config.keys, built: Date.now() };
}

const sameSettings = (current) => current?.version === VERSION && ["cursor", "keys"].every((name) => Boolean(current?.[name]) === config[name]);

/** Makes sure that the recording of this record is kept, and that the viewer shows it once it's old enough. Returns whether that worked. */
async function update(record, rebuild) {
    const { Map: map, GameId: gameId } = record;
    const current = state.maps[map];
    const kept = state.archive[gameId];
    const due = Date.now() - record.At * 1000 >= config.delayDays * DAY;
    const same = current?.key === keyOf(record) && !current.demo;
    const upToDate = same && !current.waiting && sameSettings(current) && fs.existsSync(runFile(current.key));
    const ready = same && (due ? !rebuild && upToDate : Boolean(current.waiting));
    const young = Date.now() - record.At * 1000 < 2 * DAY;
    // A recording goes on after the record, so look for a longer one for some time
    const look = kept ? young && kept.tag !== "unknown" : !(state.missing[gameId] > Date.now());
    if (ready && !look) return true;

    const temp = fs.mkdtempSync(path.join(config.temp, "job-"));
    try {
        const found = look ? await recordings.get(gameId, kept?.tag, temp) : null;
        let file = found?.file;
        if (!file && !kept) {
            if (look) state.missing[gameId] = Date.now() + (young ? 0 : DAY);
            return ready;
        }
        if (!ready) {
            if (!file) {
                file = path.join(temp, "kept.teehistorian");
                await pipeline(fs.createReadStream(archiveFile(gameId)), zlib.createBrotliDecompress(), fs.createWriteStream(file));
            }
            const built = await build(record, file, temp, due);
            if (!built) {
                // Not uploaded completely yet, or the record was changed by hand
                state.missing[gameId] = Date.now() + (young ? 0 : DAY);
                return false;
            }
            if (found?.file) await compress(file, archiveFile(gameId));
            state.maps[map] = built;
            console.log(`${map}: ${record.Name} ${sql.formatTime(record.Time)}${due ? "" : ", shown later"}`);
        } else if (found?.file) {
            await compress(file, archiveFile(gameId));
        }
        if (found?.file) state.archive[gameId] = { tag: found.tag };
        delete state.missing[gameId];
        return true;
    } finally {
        fs.rmSync(temp, { recursive: true, force: true });
    }
}

/** Shows a record from one of the demos of its map. Returns whether that worked. */
async function updateFromDemo(record, list, rebuild) {
    if (Date.now() - record.At * 1000 < config.delayDays * DAY) return false;
    const key = keyOf(record);
    const current = state.maps[record.Map];
    const upToDate = current?.key === key && current.demo && sameSettings(current) && fs.existsSync(runFile(key));
    if (!rebuild && upToDate && list.some((demo) => demo.name === current.demo && demo.tag === current.demoTag)) return true;

    const temp = fs.mkdtempSync(path.join(config.temp, "demo-"));
    try {
        for (const demo of list) {
            const known = state.demos[demo.name];
            if (rebuild || known?.tag !== demo.tag || known.version !== VERSION) {
                state.demos[demo.name] = { tag: demo.tag, version: VERSION };
                try {
                    state.demos[demo.name].finishes = await demos.finishes(demo, temp);
                } catch (err) {
                    state.demos[demo.name].problem = `can't be read: ${err.message}`;
                }
            }
            const entry = state.demos[demo.name];
            const finish = entry.finishes && demos.find(entry.finishes, record);
            if (!finish) continue;
            try {
                const { bin, start, end, sameMap } = await demos.build(demo, finish, record, temp, BEFORE, AFTER);
                const shown = record.heldBefore ? demos.addRecordFlag(bin, 0) : bin;
                fs.writeFileSync(runFile(key), await promisify(zlib.gzip)(removeInput(shown), { level: 9 }));
                delete entry.problem;
                state.maps[record.Map] = {
                    key, name: record.Name, time: record.Time, gameId: record.GameId, demo: demo.name, demoTag: demo.tag,
                    cid: finish.cid, start, finish: end, sameMap, version: VERSION, cursor: config.cursor, keys: config.keys, built: Date.now(),
                };
                console.log(`${record.Map}: ${record.Name} ${sql.formatTime(record.Time)}, from ${demo.name}`);
                return true;
            } catch (err) {
                entry.problem = err.message;
            }
        }
        return false;
    } finally {
        fs.rmSync(temp, { recursive: true, force: true });
    }
}

/** Says once why a demo isn't shown. */
function reportDemos(all, records) {
    const names = new Set();
    for (const demo of [...all.values()].flat()) {
        names.add(demo.name);
        const entry = (state.demos[demo.name] ??= { tag: demo.tag });
        const map = records.has(demo.map) ? demo.map : [...records.keys()].find((name) => name.toLowerCase() === demo.map.toLowerCase());
        const shown = state.maps[map];
        const best = records.get(map)?.[0];
        let status = "not rank 1";
        if (shown?.demo === demo.name) status = "shown";
        else if (!demo.map) status = "not a demo";
        else if (!best) status = `the map ${demo.map} has no records`;
        else if (entry.problem) status = entry.problem;
        else if (!shown?.demo && Date.now() - best.At * 1000 < config.delayDays * DAY) status = `rank 1 of ${map} is too new to be shown`;
        else if (shown && !shown.demo) status = `${map} already has a recording of the server`;
        else if (shown) status = `${map} is already shown from ${shown.demo}`;
        else if (entry.finishes) {
            const own = entry.finishes.filter((f) => f.time).map((f) => `${f.name} ${sql.formatTime(f.time)}`);
            status = `rank 1 of ${map} is ${best.Name} ${sql.formatTime(best.Time)}, the demo has ${own.slice(-3).join(", ") || "no finish"}`;
        }
        if (status !== entry.status && status !== "shown") console.log(`${demo.name}: not used, ${status}`);
        entry.status = status;
    }
    for (const name of Object.keys(state.demos)) if (!names.has(name)) delete state.demos[name];
}

async function main() {
    for (const name of ["recordings", "maps"]) {
        if (!config[name]) throw new Error(`${name === "maps" ? "MAPS_LOCATION" : "RANK1_RECORDINGS"} is missing in .env`);
    }
    const rebuild = process.argv.includes("--rebuild");
    fs.rmSync(config.temp, { recursive: true, force: true });
    for (const dir of [config.archive, config.runs, config.temp, config.demos]) fs.mkdirSync(dir, { recursive: true });
    state = fs.existsSync(config.state) ? JSON.parse(fs.readFileSync(config.state, "utf8")) : { maps: {}, archive: {}, missing: {} };
    state.demos ??= {};
    const allDemos = demos.list();

    const connection = await sql.newMysqlConn();
    const [[rows], [history]] = await Promise.all([connection.query(recordsQuery), connection.query(historyQuery)]).finally(() => connection.end());
    if (!rows.length) throw new Error("The database has no records, so nothing was changed");

    const records = new Map();
    for (const row of rows) {
        if (!records.has(row.Map)) records.set(row.Map, []);
        records.get(row.Map).push(row);
    }

    const best = new Map();
    for (const old of history) {
        const at = records.get(old.Map)?.[0]?.At;
        if (old.At < at && !(best.get(old.Map)?.Time <= old.Time)) best.set(old.Map, old);
    }
    for (const row of rows) row.heldBefore = best.get(row.Map)?.Name === row.Name;

    let failed = 0;
    const queue = [...records];
    await Promise.all(
        Array.from({ length: WORKERS }, async () => {
            for (let next; (next = queue.shift()); ) {
                const [map, candidates] = next;
                let shown = false;
                for (const record of candidates) {
                    try {
                        shown = /^[0-9a-f-]{36}$/.test(record.GameId) && (await update(record, rebuild));
                    } catch (err) {
                        failed++;
                        if (!state.archive[record.GameId]) state.missing[record.GameId] = Date.now() + DAY / 24;
                        // Keep what's there if it's this record
                        shown = state.maps[map]?.key === keyOf(record) && !state.maps[map].demo;
                        console.error(`${map}: ${err.message}`);
                    }
                    if (!shown) {
                        const list = (allDemos.get(map.toLowerCase()) || []).filter((d) => d.map === map || !records.has(d.map)).sort((a, b) => (b.map === map) - (a.map === map));
                        shown = await updateFromDemo(record, list, rebuild);
                    }
                    if (shown) break;
                }
                if (!shown) delete state.maps[map];
                save();
            }
        }),
    );

    // Beaten and deleted records are kept for a while, a deleted one can make them rank 1 again
    for (const map of Object.keys(state.maps)) if (!records.has(map)) delete state.maps[map];
    reportDemos(allDemos, records);
    const used = new Set(Object.values(state.maps).map((m) => m.gameId));
    for (const [gameId, kept] of Object.entries(state.archive)) {
        if (used.has(gameId)) delete kept.unusedSince;
        else if (!kept.unusedSince) kept.unusedSince = Date.now();
        else if (Date.now() - kept.unusedSince > config.keepDays * DAY) {
            fs.rmSync(archiveFile(gameId), { force: true });
            delete state.archive[gameId];
        }
    }
    const wanted = new Set(rows.map((r) => r.GameId));
    for (const gameId of Object.keys(state.missing)) if (!wanted.has(gameId)) delete state.missing[gameId];
    save();
    const files = new Set(Object.values(state.maps).filter((m) => !m.waiting).map((m) => path.basename(runFile(m.key))));
    for (const file of fs.readdirSync(config.runs)) if (!files.has(file)) fs.rmSync(path.join(config.runs, file));
    if (failed) process.exitCode = 1;
}

// Only one at a time
function lock() {
    fs.mkdirSync(path.dirname(config.lock), { recursive: true });
    try {
        fs.writeFileSync(config.lock, String(process.pid), { flag: "wx" });
    } catch (err) {
        if (err.code !== "EEXIST") throw err;
        try {
            const pid = Number(fs.readFileSync(config.lock, "utf8"));
            if (!pid) throw new Error("empty");
            process.kill(pid, 0);
        } catch {
            fs.rmSync(config.lock, { force: true }); // left by one that was stopped
            return lock();
        }
        console.error("The job is already running");
        process.exit(1);
    }
    process.on("exit", () => fs.rmSync(config.lock, { force: true }));
}

lock();
main().catch((err) => {
    console.error(err.message || err.code);
    process.exitCode = 1;
});
