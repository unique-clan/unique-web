const path = require("path");

const { SCREENSHOTS_LOCATION, MAPS_LOCATION } = process.env;

module.exports = SCREENSHOTS_LOCATION || (MAPS_LOCATION ? path.join(MAPS_LOCATION, "screenshots") : null);
