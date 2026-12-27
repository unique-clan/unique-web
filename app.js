require("dotenv").config();
var express = require("express");
var path = require("path");
var favicon = require("serve-favicon");
var logger = require("morgan");
var helmet = require("helmet");
var contentDisposition = require("content-disposition");
var escape = require("escape-html");

// Load App routes
var index = require("./routes/index");
var ranks = require("./routes/ranks");
var rank1 = require("./rank1-viewer");
const screenshotsLocation = require("./app/screenshots");

var app = express();

// Production security
app.use(helmet({
    contentSecurityPolicy: false,
}));

// view engine setup
app.set("views", path.join(__dirname, "views"));
app.set("view engine", "pug");

app.use(favicon(path.join(__dirname, "public", "favicon/favicon.ico")));

app.use("/static", express.static(path.join(__dirname, "public")));
if (process.env.MAPS_LOCATION) {
    app.use(
        "/static/maps",
        express.static(path.join(process.env.MAPS_LOCATION, "maps"), {
            setHeaders: function (res, path) {
                if (path.endsWith(".map")) {
                    res.setHeader("Content-Disposition", contentDisposition(path));
                }
            },
        }),
    );
}
if (screenshotsLocation) {
    app.use("/static/img/maps", express.static(screenshotsLocation));
}

app.use("/rank1", rank1.router);

app.use(logger("dev"));

if (process.env.BEHIND_PROXY === "true") {
    app.set("trust proxy", 1); // trust first proxy
}

// make html escape function available in all views
app.locals.escape = escape;

app.use(function (req, res, next) {
    res.locals.path = req.path;
    next();
});

// Add the app routes
app.use("/", index);
app.use("/ranks", ranks);

// catch 404 and forward to error handler
app.use(function (req, res, next) {
    var err = new Error("Not Found");
    err.status = 404;
    next(err);
});

// error handler
app.use(function (err, req, res, next) {
    // set locals, only providing error in development
    res.locals.message = err.message;
    res.locals.error = req.app.get("env") === "development" ? err : {};
    // render the error page
    if (!res.headersSent) {
        res.status(err.status || 500);
        res.render("error");
    }
});

module.exports = app;
