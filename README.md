# VOD Shelf for Twitch

Firefox add-on to watch, rewind, trim and download Twitch VODs, including recent streams missing from the channel page.
A from-scratch replacement for "Twitch VOD Downloader and Viewer" 2.15, which stopped working. No code is shared with it.

![VOD Shelf open over a Twitch page](docs/screenshot.png)

## Install

Download `vod-shelf-1.0.1.zip` from the [latest release](https://github.com/umyeshihello/vod-shelf/releases/latest).

- **To try it:** open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on**, pick `vod-shelf-1.0.1.zip`. It goes away when Firefox restarts.
- **To keep it:** normal Firefox only keeps signed add-ons. Submit the zip at <https://addons.mozilla.org/developers/> as
  "On your own" (unlisted), then install the signed `.xpi` it gives you. One person can sign it and share that file.
- Firefox Developer Edition, Nightly and ESR can install the zip unsigned if `xpinstall.signatures.required` is `false` in `about:config`.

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

No analytics and no server of its own. It talks to Twitch and to TwitchTracker, which sees the channel names you look up.
Your Twitch login token is read from the Twitch page, kept in memory, and only sent to Twitch.

## Development

`node --test test/` runs the unit tests. Third-party code in `extension/vendor` is unmodified from npm:
hls.js 1.7.5 (Apache-2.0) and mediabunny 1.66.8 (MPL-2.0).
