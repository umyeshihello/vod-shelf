# VOD Shelf for Twitch

Firefox add-on to watch, rewind, trim and download Twitch VODs, including recent streams missing from the channel page.
A from-scratch replacement for "Twitch VOD Downloader and Viewer" 2.15, which stopped working. No code is shared with it.

![VOD Shelf open over a Twitch page](docs/screenshot.png)

## Install

1. Download [`vod-shelf.xpi`](https://github.com/umyeshihello/vod-shelf/releases/latest/download/vod-shelf.xpi).
2. Drag it into a Firefox window and choose **Add**.

It's signed by Mozilla, so it stays installed after a restart. From 1.0.2 on, Firefox also
updates it automatically. If you have 1.0.1, install the new version once by hand.

To run it from source instead, open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on** and pick
`extension/manifest.json`. That lasts until Firefox restarts.

Needs Firefox 140 or newer.

## Limits

- Twitch deletes stream files itself, within 60 days at most and often sooner. Expired streams can't be recovered.
- If a channel saves no VODs and isn't on TwitchTracker, only its latest stream can be found. The add-on searches back from when it
  ended, up to 24 hours, which can take a few minutes the first time.
- Subscriber-only VODs need a logged-in, subscribed account.
- Sound Twitch has muted for copyright stays muted.
- Cuts start on the nearest earlier keyframe, usually within 2 seconds.
- A download needs about twice its size in free disk space until it finishes saving.

## Privacy

No analytics and no server of its own. Nothing is saved between Firefox sessions: stream lists and found streams are kept in
memory and forgotten when Firefox closes. While a download runs, its data sits in a temporary file, which is deleted once the
video is in your Downloads folder (or at the next start, if Firefox was closed midway).

It talks to Twitch and to TwitchTracker, which sees the channel names you look up.
Your Twitch login token is read from the Twitch page, kept in memory, and only sent to Twitch.

## Development

`node --test` runs the unit tests. Third-party code in `extension/vendor` is unmodified from npm:
hls.js 1.7.5 (Apache-2.0) and mediabunny 1.66.8 (MPL-2.0).

To release: raise `version` in `extension/manifest.json`, commit, then push a matching tag such as `v1.0.3`. GitHub Actions
gets it signed by Mozilla and publishes it, and installed copies update from there. If Mozilla holds the version for review,
re-run the job once it's approved.
