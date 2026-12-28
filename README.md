# Unique Clan Website
Copyright (c) 2020 [edg-l](https://github.com/edg-l), [Tezcan](https://github.com/hopetez), [timakro](https://github.com/timakro)

# Dependencies
- [Node.js](https://nodejs.org/en/) 20.9 or newer (recommended LTS)

# Environment variables
- Server: `PORT` (default `3000`), `BEHIND_PROXY` node.js is behind reverse proxy? (default `false`)
- MySQL: `MYSQL_HOST`, `MYSQL_PORT`, `MYSQL_USER`, `MYSQL_PASSWORD`, `MYSQL_DATABASE`
- Maps: `MAPS_LOCATION` location of unique-maps repository, `SCREENSHOTS_LOCATION` folder with the map screenshots (default `screenshots` inside `MAPS_LOCATION`)
- Map preview: `PREVIEW_HIDE` what isn't shown, of `flag`, `shield`, `heart`, `shotgun`, `grenade`, `laser` and `ninja` (default `shotgun,laser,ninja`), `PREVIEW_HIDE_NO_WPNS` what else isn't shown on maps with `no_wpns` in their name (default `grenade`)

# How-to
- `git clone https://github.com/unique-clan/unique-web`
- `cd unique-web`
- `npm install`
- `npm start` Will listen on `localhost:3000` by default

# Javascript style
We follow [StandardJS](https://standardjs.com/)
