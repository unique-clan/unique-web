var express = require("express");
var router = express.Router();
var debug = require("debug")("uniqueweb:router");
var fs = require("fs/promises");
var { randomUUID } = require("crypto");
var sharp = require("sharp");
var path = require("path");
const NodeCache = require("node-cache");
const ServerStatus = require("../app/serverstatus");
const sql = require("../app/sql");
const screenshotsLocation = require("../app/screenshots");
const rank1 = require("../rank1-viewer");

var serverStatus = new ServerStatus();

const thumbnailsLocation = path.join(__dirname, "../public/img/mapthumb");

async function createThumbnail(map) {
    const thumbnail = path.join(thumbnailsLocation, map + ".png");
    try {
        await fs.access(thumbnail);
        return;
    } catch (e) {
    }
    const unfinished = path.join(thumbnailsLocation, randomUUID() + ".tmp");
    try {
        await sharp(path.join(screenshotsLocation, map + ".png")).resize({ width: 720 }).png().toFile(unfinished);
        await fs.rename(unfinished, thumbnail);
    } catch (e) {
        debug(e);
        await fs.rm(unfinished, { force: true }).catch(debug);
    }
}

async function createThumbnails(maps) {
    if (screenshotsLocation) {
        await Promise.all(maps.map((map) => createThumbnail(map.Map)));
    }
}

const homeCache = new NodeCache({ stdTTL: 120 });

async function getHomeActivity() {
    const cached = homeCache.get("activity");
    if (cached) {
        return cached;
    }
    const [maps, records] = await Promise.all([
        sql.query(
            "SELECT Map, Server, Mapper, Timestamp FROM record_maps ORDER BY Timestamp DESC, Map COLLATE utf8mb4_general_ci LIMIT 3;",
        ),
        sql.query("SELECT Map, Name, Timestamp, Time FROM cache_records ORDER BY Timestamp DESC LIMIT 100;"),
    ]);
    const seen = new Set();
    const latestRecords = records.filter((r) => !seen.has(r.Map) && seen.add(r.Map)).slice(0, 6);

    await createThumbnails(maps);
    const activity = { maps: maps, records: latestRecords };
    homeCache.set("activity", activity);
    return activity;
}

async function orFallback(promise, fallback) {
    let timer;
    const timeout = new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error("Timed out")), 3000);
    });
    try {
        return await Promise.race([promise, timeout]);
    } catch (e) {
        debug("Home page data unavailable: %s", e);
        return fallback;
    } finally {
        clearTimeout(timer);
    }
}

/* GET home page. */
router.get("/", async function (req, res, next) {
    const [activity, locations] = await Promise.all([
        orFallback(getHomeActivity(), { maps: [], records: [] }),
        orFallback(serverStatus.getServerList(), []),
    ]);
    res.render("index", {
        title: "Unique Clan",
        maps: activity.maps,
        records: activity.records,
        locations: locations,
        formatTime: sql.formatTime,
        getMappers: sql.getMappers,
    });
});

router.get("/member", function (req, res, next) {
    res.render("member", {
        title: "Members | Unique",
    });
});

router.get("/serverstatus", async function (req, res, next) {
    try {
        const locations = await serverStatus.getServerList();
        res.render("serverstatus", {
            title: "Server Status | Unique",
            locations: locations,
        });
    } catch (err) {
        next(err);
    }
});

router.get("/serverstatus/:location", function (req, res, next) {
    // Redirect old location-specific URLs to main page
    res.redirect("/serverstatus");
});

router.get("/submit", function (req, res, next) {
    res.render("mapupload", {
        title: "Submit Map | Unique",
    });
});

router.get("/tournaments", function (req, res, next) {
    res.render("tournaments", {
        title: "Tournaments | Unique",
    });
});

router.get("/maps", async function (req, res, next) {
    let search = null;
    let pattern = "%";
    let mapperPattern = "%";
    if (typeof req.query.search === "string" && req.query.search.trim()) {
        search = req.query.search.trim();
        pattern = "%" + sql.escapeLike(req.query.search).replace(/ /g, "%") + "%";
        mapperPattern = "%" + sql.escapeLike(req.query.search) + "%";
        const map = await sql.query(
            'SELECT IFNULL((SELECT Map FROM record_maps WHERE Map=?), (SELECT Map FROM record_maps WHERE Map COLLATE utf8mb4_general_ci LIKE ? HAVING COUNT(*) = 1)) AS Map;',
            [search, pattern],
        );
        if (map[0].Map) {
            res.redirect("/map/" + encodeURIComponent(map[0].Map));
            return;
        }
    }
    const mapCount = await sql.query(
        'SELECT COUNT(*) as Count FROM record_maps WHERE (Map COLLATE utf8mb4_general_ci LIKE ? OR Mapper COLLATE utf8mb4_general_ci LIKE ?);',
        [pattern, mapperPattern],
    );
    const pageCount = Math.ceil(mapCount[0]["Count"] / 30);
    const page = Math.min(Math.max(1, req.query.page), pageCount) || 1;
    const maps = await sql.query(
        'SELECT Map, Server, Mapper, Timestamp FROM record_maps WHERE (Map COLLATE utf8mb4_general_ci LIKE ? OR Mapper COLLATE utf8mb4_general_ci LIKE ?) ORDER BY Timestamp DESC, Map COLLATE utf8mb4_general_ci LIMIT ?, 30;',
        [pattern, mapperPattern, (page - 1) * 30],
    );
    await createThumbnails(maps);
    res.render("maps", {
        title: "Maps | Unique",
        page: page,
        pageCount: pageCount,
        maps: maps,
        search: search,
        getMappers: sql.getMappers,
    });
});

router.get("/map/:map", async function (req, res, next) {
    const map = await sql.query(
        "SELECT Map, Server, Mapper, Timestamp, (SELECT COUNT(DISTINCT Name) FROM record_race WHERE Map = l.Map) AS Finishers FROM record_maps l WHERE Map = ?;",
        [req.params.map],
    );
    if (!map.length) {
        res.status(404).render("error", { message: "Not Found", error: { status: 404 } });
        return;
    }

    const [topTen, lastRecords] = await Promise.all([
        sql.cachedQuery(
            "SELECT RANK() OVER (ORDER BY Time) AS rank, Name, Time FROM (SELECT Name, MIN(Time) AS Time FROM record_race WHERE Map=? GROUP BY Name ORDER BY Time) v LIMIT 10;",
            [map[0].Map],
        ),
        sql.cachedQuery(
            "SELECT Name, Timestamp, Time FROM cache_records WHERE Map=? ORDER BY Timestamp DESC LIMIT 100;",
            [map[0].Map],
        ),
    ]);

    res.render("map", {
        title: req.params.map + " | Unique",
        map: map[0],
        topTen: topTen,
        lastRecords: lastRecords,
        rank1: rank1.runOf(map[0].Map, topTen),
        hide: hiddenInPreview(map[0].Map),
        formatTime: sql.formatTime,
        getMappers: sql.getMappers,
    });
});

function hiddenInPreview(map) {
    const lists = [process.env.PREVIEW_HIDE ?? "shotgun,laser,ninja"];
    if (/no_wpns/i.test(map)) lists.push(process.env.PREVIEW_HIDE_NO_WPNS ?? "grenade");
    return lists.join(",").split(",").map((name) => name.trim()).filter(Boolean).join(",");
}

router.get("/mapper/:mapper", async function (req, res, next) {
    const pattern = "%" + sql.escapeLike(req.params.mapper) + "%";
    let maps = await sql.query(
        'SELECT Map, Server, Mapper, Timestamp FROM record_maps WHERE Mapper LIKE ? ORDER BY Timestamp DESC, Map COLLATE utf8mb4_general_ci;',
        [pattern],
    );
    maps = maps.filter((map) => sql.getMappers(map).includes(req.params.mapper));
    if (!maps.length) {
        res.status(404).render("error", { message: "Not Found", error: { status: 404 } });
        return;
    }

    await createThumbnails(maps);

    res.render("mapper", {
        title: `Maps by ${req.params.mapper} | Unique`,
        mapper: req.params.mapper,
        mapCount: maps.length,
        categories: {
            Short: maps.filter((m) => m.Server.startsWith("Short")),
            Middle: maps.filter((m) => m.Server.startsWith("Middle")),
            Long: maps.filter((m) => m.Server.startsWith("Long")),
            Fastcap: maps.filter((m) => m.Server.startsWith("Fastcap")),
        },
        getMappers: sql.getMappers,
    });
});

module.exports = router;
