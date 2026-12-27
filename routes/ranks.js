var express = require("express");
var router = express.Router();
const sql = require("../app/sql");

const topRecordsQuery =
    "SELECT RANK() OVER (ORDER BY recordsCount DESC) AS rank, Name, recordsCount FROM (SELECT Name, COUNT(*) as recordsCount FROM cache_ranks WHERE Rank=1 GROUP BY Name ORDER BY recordsCount DESC) v LIMIT 10;";
const topRecordsCategoryQuery =
    "SELECT RANK() OVER (ORDER BY recordsCount DESC) AS rank, Name, recordsCount FROM (SELECT Name, COUNT(*) as recordsCount FROM cache_ranks rr INNER JOIN record_maps rm ON rr.Map = rm.Map WHERE rr.Rank=1 AND rm.Server LIKE ? GROUP BY Name ORDER BY recordsCount DESC) v LIMIT 10;";
const topPointsQuery =
    "SELECT RANK() OVER (ORDER BY Points DESC) AS rank, Name, Points FROM record_points WHERE Points > 0 ORDER BY Points DESC LIMIT 10;";
const topPointsCategoryQuery =
    "SELECT RANK() OVER (ORDER BY Points DESC) AS rank, Name, Points FROM (SELECT Name, SUM(cache_points.Points) as Points FROM cache_points JOIN record_maps ON cache_points.Map = record_maps.Map WHERE Server LIKE ? AND cache_points.Points > 0 GROUP BY Name) v WHERE Points > 0 ORDER BY Points DESC LIMIT 10;";
const lastRecordsQuery = "SELECT Map, Name, Timestamp, Time FROM cache_records ORDER BY Timestamp DESC LIMIT 100;";
const lastRecordsCategoryQuery =
    "SELECT cr.Map, cr.Name, cr.Timestamp, cr.Time FROM cache_records cr INNER JOIN record_maps rm ON cr.Map = rm.Map WHERE rm.Server LIKE ? ORDER BY cr.Timestamp DESC LIMIT 100;";
const mapCountQuery = "SELECT COUNT(*) as n from record_maps";
const mapCountCategoryQuery = "SELECT COUNT(*) as n from record_maps where Server LIKE ?";

const recordsPlayerQuery =
    "SELECT rank, recordsCount FROM (SELECT RANK() OVER (ORDER BY recordsCount DESC) AS rank, Name, recordsCount FROM (SELECT Name, COUNT(*) as recordsCount FROM cache_ranks WHERE Rank=1 GROUP BY Name ORDER BY recordsCount DESC) v) w WHERE Name=?;";
const recordsCategoryPlayerQuery =
    "SELECT rank, recordsCount FROM (SELECT RANK() OVER (ORDER BY recordsCount DESC) AS rank, Name, recordsCount FROM (SELECT Name, COUNT(*) as recordsCount FROM cache_ranks rr INNER JOIN record_maps rm ON rr.Map = rm.Map WHERE rr.Rank=1 AND rm.Server LIKE ? GROUP BY Name ORDER BY recordsCount DESC) v) w WHERE Name=?;";
const pointsPlayerQuery =
    "SELECT rank, Points FROM (SELECT RANK() OVER (ORDER BY Points DESC) AS rank, Name, Points FROM record_points WHERE Points > 0 ORDER BY Points DESC) t WHERE Name=?;";
const pointsPlayerCategoryQuery =
    "WITH own AS (SELECT SUM(p.Points) AS Points FROM record_maps m STRAIGHT_JOIN cache_points p ON p.Map = m.Map AND p.Name = ? WHERE m.Server LIKE ?) SELECT (SELECT COUNT(*) + 1 FROM (SELECT SUM(p.Points) AS Points FROM cache_points p JOIN record_maps m ON p.Map = m.Map WHERE m.Server LIKE ? AND p.Points > 0 GROUP BY p.Name) others WHERE others.Points > own.Points) AS rank, own.Points FROM own WHERE own.Points > 0;";
const lastRecordsPlayerQuery =
    "SELECT Map, Name, Timestamp, Time FROM cache_records WHERE Name=? ORDER BY Timestamp DESC LIMIT 100;";

const mapFinishedCountQuery =
    "SELECT COUNT(*) as n FROM record_maps m WHERE EXISTS (SELECT 1 FROM record_race r WHERE r.Map = m.Map AND r.Name = ?);";
const mapFinishedCountCategoryQuery =
    "SELECT COUNT(DISTINCT t1.Map) as n FROM record_race t1 INNER JOIN record_maps t2 ON t1.Map = t2.Map WHERE t1.Name=? AND t2.Server LIKE ?;";
const mapListQuery =
    "SELECT Server, t1.Map, playerTime, Rank, Points FROM (SELECT Map, MIN(Time) as playerTime FROM record_race WHERE Name=? GROUP BY Map) t1 INNER JOIN (SELECT Map, Server FROM record_maps) t2 ON t1.Map = t2.Map INNER JOIN (SELECT Map, Rank FROM cache_ranks WHERE Name=?) t3 ON t1.Map = t3.Map INNER JOIN (SELECT Map, Points FROM cache_points WHERE Name=?) t4 ON t1.Map = t4.Map";
const unfinishedMapsQuery =
    "SELECT t1.Map FROM (SELECT Map FROM record_maps WHERE Server LIKE ?) t1 LEFT JOIN (SELECT Map FROM record_race WHERE Name=?) t2 ON t1.Map = t2.Map WHERE t2.Map IS NULL;";

const searchMatchQuery =
    "SELECT COUNT(*) as n, MIN(Name) as Name, MAX(CASE WHEN Name=? THEN Name END) as exactName FROM record_points WHERE Name COLLATE utf8mb4_general_ci LIKE ?;";
const searchPlayersQuery =
    "SELECT t1.Name, t2.recordsCount, t1.Points FROM record_points t1 LEFT JOIN (SELECT Name, COUNT(*) as recordsCount FROM cache_ranks WHERE Rank = 1 GROUP BY Name) t2 ON t1.Name = t2.Name WHERE t1.Name COLLATE utf8mb4_general_ci LIKE ? ORDER BY t2.recordsCount DESC, t1.Points DESC, t1.Name COLLATE utf8mb4_general_ci LIMIT ?, 60;";

const CATEGORIES = ["Short", "Middle", "Long", "Fastcap"];

const mapCountQueries = { totalMapCount: [mapCountQuery] };
for (const category of CATEGORIES) {
    mapCountQueries[`num${category}Maps`] = [mapCountCategoryQuery, [category + "%"]];
}

async function getMapCounts() {
    const counts = await sql.cachedQueries(mapCountQueries);
    return Object.fromEntries(Object.entries(counts).map(([name, rows]) => [name, rows[0].n]));
}

router.get("/", async function (req, res, next) {
    const queries = {
        mapRecords: [topRecordsQuery],
        topPoints: [topPointsQuery],
        lastTopRanks: [lastRecordsQuery],
    };
    for (const category of CATEGORIES) {
        const params = [category + "%"];
        queries["mapRecords" + category] = [topRecordsCategoryQuery, params];
        queries["topPoints" + category] = [topPointsCategoryQuery, params];
        queries["lastTopRanks" + category] = [lastRecordsCategoryQuery, params];
    }
    const [lists, mapCounts] = await Promise.all([sql.cachedQueries(queries), getMapCounts()]);

    res.render("ranks", {
        title: "Ranks | Unique",
        formatTime: sql.formatTime,
        ...lists,
        ...mapCounts,
    });
});

router.get("/player/:name", async function (req, res, next) {
    const player = String(req.params.name);

    const [{ n: totalMapFinishedCount }] = await sql.cachedQuery(mapFinishedCountQuery, [player]);
    if (!totalMapFinishedCount) {
        res.status(404).render("error", {
            title: `${player} | Unique`,
            message: "Not Found",
            error: { status: 404 },
            heading: `No ranks for ${player}`,
            hint: "This player hasn't finished a map on our servers yet.",
        });
        return;
    }

    const queries = {
        mapRecords: [recordsPlayerQuery, [player]],
        lastRecords: [lastRecordsPlayerQuery, [player]],
        playerPoints: [pointsPlayerQuery, [player]],
        mapList: [mapListQuery, [player, player, player]],
    };
    for (const category of CATEGORIES) {
        const name = category.toLowerCase();
        const server = category + "%";
        queries[name + "MapFinishedCount"] = [mapFinishedCountCategoryQuery, [player, server]];
        queries[name + "MapRecords"] = [recordsCategoryPlayerQuery, [server, player]];
        queries[name + "Points"] = [pointsPlayerCategoryQuery, [player, server, server]];
        queries["unfinished" + category] = [unfinishedMapsQuery, [server, player]];
    }
    const [data, mapCounts] = await Promise.all([sql.cachedQueries(queries), getMapCounts()]);

    const locals = { mapRecords: data.mapRecords[0] || null, playerPoints: data.playerPoints[0] || null };
    for (const category of CATEGORIES) {
        const name = category.toLowerCase();
        locals[name + "MapFinishedCount"] = data[name + "MapFinishedCount"][0].n;
        locals[name + "MapRecords"] = data[name + "MapRecords"][0] || null;
        locals[name + "Points"] = data[name + "Points"][0] || null;
        locals[name + "MapList"] = data.mapList.filter((row) => row.Server.startsWith(category));
        locals["unfinished" + category] = data["unfinished" + category];
    }

    res.render("playerranks", {
        title: `Ranks for ${player} | Unique`,
        name: player,
        formatTime: sql.formatTime,
        lastRecords: data.lastRecords,
        totalMapFinishedCount: totalMapFinishedCount,
        ...mapCounts,
        ...locals,
    });
});

router.get("/search", async function (req, res, next) {
    let search = null;
    let pattern = "%";
    if (typeof req.query.search === "string" && req.query.search.trim()) {
        search = req.query.search.trim();
        pattern = "%" + sql.escapeLike(search).replace(/ /g, "%") + "%";
    }

    const [match] = await sql.query(searchMatchQuery, [search, pattern]);

    if (search && (match.exactName || match.n === 1)) {
        return res.redirect("/ranks/player/" + encodeURIComponent(match.exactName || match.Name));
    }

    const pageCount = Math.ceil(match.n / 60);
    const page = Math.min(Math.max(1, parseInt(req.query.page, 10)), pageCount) || 1;
    const players = await sql.query(searchPlayersQuery, [pattern, (page - 1) * 60]);

    res.render("playersearch", {
        title: "Players | Unique",
        page: page,
        pageCount: pageCount,
        players: players,
        search: search,
    });
});

module.exports = exports = router;
