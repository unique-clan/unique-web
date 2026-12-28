# Rank 1 viewer

Shows the rank 1 run of a map on its map page (`/map/<name>`), with a "Watch rank 1" button on the screenshot. There is nothing to download.

A background job looks up the rank 1 of every map in the database and takes the recording that belongs to it from the storage. It needs no list of recordings: `record_race.GameId` is the file name. Records without a `GameId` (before October 2025) can only be shown from a demo, see below.

- **New rank 1:** its recording is kept right away, the run appears on the website after 7 days. Until then the page has no viewer, because beaten runs aren't shown either.
- **Rank 1 deleted:** the previous record is shown again.
- **Beaten or deleted:** the recording is kept, the run is removed from the website.
- **Database or storage not reachable:** nothing is changed.

## Demos

Demos of old records go into `data/demos/`, subfolders are fine and the file names don't matter. The job finds out the map, who finished and in what time. If that is the rank 1 of the map, it shows the run. For every demo it can't use, it says why, once.

- A recording of the server is preferred if there is one.
- The demo needs the finish in it, and the player has to be visible for the whole run.
- Demos stay private. If one is removed from the folder, its run is gone from the website after the next job.

## Storage

`RANK1_RECORDINGS` is a folder on the same machine or an address such as `https://storage.example/teehistorian`. The recordings have to be directly in it as `<GameId>.teehistorian`, from all locations together.

- With an address, the job sends `GET <address>/<GameId>.teehistorian` and expects 404 if there is no such file. `RANK1_RECORDINGS_TOKEN` is sent as `Authorization: Bearer <token>`. Signed S3 requests aren't supported.
- Recordings should be uploaded once they are complete. If one is replaced by a longer one within 2 days, the job takes that.
- **Recordings must not be public.** They have the `/timeout` codes of players, which let others take over their tee.

Once the job has kept a recording, the storage may delete it. A record that becomes rank 1 later on (because others were deleted) can only be shown if its recording is still in the storage or was kept because it was rank 1 before.

## Settings

| Name | Default | |
| --- | --- | --- |
| `RANK1_RECORDINGS` | | Folder or address of the storage |
| `RANK1_RECORDINGS_TOKEN` | | Token for the address |
| `RANK1_GAME_DATA` | | `data` folder of DDNet |
| `RANK1_DELAY_DAYS` | 7 | Age at which a record is shown |
| `RANK1_KEEP_DAYS` | forever | How many days recordings of former records are kept |
| `RANK1_CURSOR` | `false` | `true` shows the cursor of the player |
| `RANK1_KEYS` | `false` | `true` adds a button that shows the pressed keys |
| `RANK1_FLAG` | `true` | `false` removes the blue flag of the record holder |
| `RANK1_FLAG_BUTTON` | `false` | `true` adds a button that hides the flag |
| `RANK1_DEMOS` | `data/demos` | Folder with demos of players |
| `RANK1_DATA` | `data` | Folder for everything the job writes |

## Files

- `data/archive/` has the recordings, compressed with Brotli. Private. To read one: `brotli -d <file>`
- `data/demos/` has demos of players for old records. Private
- `data/runs/` has what the viewer loads: only the run itself, without other players or messages of the server
- `data/state.json` says what is shown on which map
- `tools/libtw2.patch` are the converters, as changes to [libtw2](https://github.com/heinrich5991/libtw2)
- `assets/` has graphics and sounds of DDNet

After a change to the converters, `node rank1-viewer/job.js --rebuild` creates all runs again from the kept recordings.
