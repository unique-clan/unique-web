// What the website needs: addresses of the viewer, and which run belongs on a map page
const express = require("express");
const fs = require("fs");
const path = require("path");
const config = require("./config");

const router = (exports.router = express.Router());

router.use("/assets", express.static(path.join(__dirname, "assets")));
router.use("/viewer", express.static(path.join(__dirname, "viewer")));

// Never the recordings, only the runs that were made from them
router.get("/run/:key", function (req, res, next) {
    if (!/^[0-9a-f]{20}$/.test(req.params.key)) return next();
    res.set({ "Content-Type": "application/octet-stream", "Content-Encoding": "gzip" });
    res.sendFile(req.params.key + ".bin.gz", { root: config.runs, maxAge: "30d", immutable: true, acceptRanges: false }, function (err) {
        if (!err || res.headersSent) return;
        res.removeHeader("Content-Encoding");
        next();
    });
});

// Skins and map graphics by lower-case name. Names are only looked up, never used as a path.
const images = {};
function find(kind, name) {
    if (!images[kind]) {
        images[kind] = new Map();
        try {
            for (const file of fs.readdirSync(path.join(config.gameData, kind))) {
                if (/\.png$/i.test(file)) images[kind].set(file.slice(0, -4).toLowerCase(), file);
            }
        } catch {
            console.error("RANK1_GAME_DATA is not set to the data folder of DDNet, the rank 1 viewer has no " + kind);
        }
    }
    return images[kind].get(name.toLowerCase());
}
for (const [url, folder] of [["skin", "skins"], ["mapres", "mapres"]]) {
    router.get(`/${url}/:name`, function (req, res, next) {
        const file = find(folder, req.params.name);
        if (!file) return res.status(404).end();
        res.sendFile(file, { root: path.join(config.gameData, folder), maxAge: "1d" });
    });
}

let state = { maps: {} };
let read = 0;

/** The run to show for the best times of a map, or null. New records wait for some days, beaten and deleted ones are gone at once. */
exports.runOf = function (map, topTen) {
    try {
        const { mtimeMs } = fs.statSync(config.state);
        if (mtimeMs !== read) {
            state = JSON.parse(fs.readFileSync(config.state, "utf8"));
            read = mtimeMs;
        }
    } catch {
        return null; // The job hasn't run yet
    }
    const run = Object.hasOwn(state.maps, map) && state.maps[map];
    return run && !run.waiting && topTen.some((r) => Number(r.rank) === 1 && r.Name === run.name && Math.abs(r.Time - run.time) < 0.0005) ? { ...run, cursor: config.cursor && run.cursor, keys: config.keys && run.keys, flag: config.flag, flagButton: config.flag && config.flagButton } : null;
};
