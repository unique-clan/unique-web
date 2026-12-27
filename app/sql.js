var exports = (module.exports = {});
const mysql = require("mysql2/promise");
const NodeCache = require("node-cache");

var cacheOptions = {};

if (process.env.TW_DB_CACHE_TIME) {
    cacheOptions.stdTTL = parseInt(process.env.TW_DB_CACHE_TIME);
} else {
    cacheOptions.stdTTL = 120;
}

const dbCache = new NodeCache(cacheOptions);

var mysqlOptions = {
    host: process.env.MYSQL_HOST,
    user: process.env.MYSQL_USER,
    port: process.env.MYSQL_PORT,
    password: process.env.MYSQL_PASSWORD,
    database: process.env.MYSQL_DATABASE,
};

let pool = null;

exports.query = async function (query, params = []) {
    pool ??= mysql.createPool({ ...mysqlOptions, connectionLimit: 5, maxIdle: 0, idleTimeout: 60000 });
    const [rows] = await pool.execute(query, params);
    return rows;
};

const running = new Map();

exports.cachedQuery = async function (query, params = []) {
    const key = JSON.stringify([query, params]);
    const cached = dbCache.get(key);
    if (cached !== undefined) {
        return cached;
    }
    if (!running.has(key)) {
        const result = exports.query(query, params)
            .then((rows) => {
                dbCache.set(key, rows);
                return rows;
            })
            .finally(() => running.delete(key));
        running.set(key, result);
    }
    return running.get(key);
};

exports.cachedQueries = async function (queries) {
    const entries = Object.entries(queries).map(async ([name, args]) => [name, await exports.cachedQuery(...args)]);
    return Object.fromEntries(await Promise.all(entries));
};

exports.newMysqlConn = async function () {
    return await mysql.createConnection(mysqlOptions);
};

function pad(n, width, z) {
    z = z || "0";
    n = n + "";
    return n.length >= width ? n : new Array(width - n.length + 1).join(z) + n;
}

exports.formatTime = function (time) {
    var ms = (time % 1).toFixed(3).substring(2);
    var minutes = Math.floor(time / 60);
    var seconds = Math.floor(time - minutes * 60);
    return `${pad(minutes, 2)}:${pad(seconds, 2)}.${pad(ms, 3)}`;
};

exports.escapeLike = function (pattern) {
    return pattern.replace(/%/g, "\\%").replace(/_/g, "\\_");
};

exports.getMappers = function (map) {
    return map.Mapper.split(/, | & /);
};
