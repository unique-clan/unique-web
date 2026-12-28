// Settings, from the .env file of the website
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "../.env"), quiet: true });

const data = path.resolve(__dirname, process.env.RANK1_DATA || "data");

module.exports = {
    // Folder or http(s) address that has the recordings as <GameId>.teehistorian
    recordings: process.env.RANK1_RECORDINGS,
    token: process.env.RANK1_RECORDINGS_TOKEN,
    maps: process.env.MAPS_LOCATION && path.resolve(__dirname, "..", process.env.MAPS_LOCATION, "maps"),
    // Demos of players, for records without a recording
    demos: process.env.RANK1_DEMOS ? path.resolve(__dirname, process.env.RANK1_DEMOS) : path.join(data, "demos"),
    // "data" folder of DDNet, for skins and map graphics
    gameData: process.env.RANK1_GAME_DATA && path.resolve(__dirname, process.env.RANK1_GAME_DATA),
    // How old a record has to be before the website shows its run
    delayDays: Number(process.env.RANK1_DELAY_DAYS || 7),
    // How long the recordings of beaten or deleted records are kept, forever if it isn't set
    keepDays: Number(process.env.RANK1_KEEP_DAYS || Infinity),
    cursor: process.env.RANK1_CURSOR === "true",
    keys: process.env.RANK1_KEYS === "true",
    flag: process.env.RANK1_FLAG !== "false",
    flagButton: process.env.RANK1_FLAG_BUTTON === "true",
    state: path.join(data, "state.json"),
    lock: path.join(data, "lock"),
    archive: path.join(data, "archive"), // private, has the /timeout codes of players
    runs: path.join(data, "runs"), // public, only the run itself
    temp: path.join(data, "temp"),
};
