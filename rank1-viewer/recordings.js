// Gets recordings from where the game servers upload them: a folder on this machine or an http(s) address
const fs = require("fs");
const path = require("path");
const { Readable } = require("stream");
const { pipeline } = require("stream/promises");
const config = require("./config");

/**
 * Returns null if there's no such recording, { same: true } if it's still the one with the tag,
 * otherwise { file, tag }. The file belongs to the storage unless it was downloaded into the temp folder.
 */
exports.get = async function (gameId, tag, temp) {
    const name = gameId + ".teehistorian";

    if (!/^https?:/.test(config.recordings)) {
        const file = path.join(config.recordings, name);
        let stat;
        try {
            stat = fs.statSync(file);
        } catch (err) {
            if (err.code === "ENOENT") {
                fs.accessSync(config.recordings); // The storage itself has to be there
                return null;
            }
            throw err;
        }
        const now = `${stat.size}-${Math.round(stat.mtimeMs)}`;
        return now === tag ? { same: true } : { file, tag: now };
    }

    const headers = {};
    if (config.token) headers.Authorization = "Bearer " + config.token;
    const abort = new AbortController();
    const res = await fetch(config.recordings.replace(/\/*$/, "/") + name, {
        headers,
        signal: AbortSignal.any([abort.signal, AbortSignal.timeout(10 * 60 * 1000)]),
    });
    const now = res.headers.get("etag") || res.headers.get("last-modified") || "unknown";
    if (!res.ok || now === tag) {
        abort.abort();
        if (res.ok) return { same: true };
        if (res.status === 404) return null;
        throw new Error(`The storage answered with ${res.status}`);
    }
    const file = path.join(temp, name);
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(file));
    return { file, tag: now };
};
