import test from "node:test";
import assert from "node:assert/strict";
import * as L from "../extension/lib.js";

test("parseTarget", () => {
  const eq = (s, v) => assert.deepEqual(L.parseTarget(s), v, s);
  eq("https://www.twitch.tv/videos/2972277360?t=1h", { vod: "2972277360" });
  eq("https://www.twitch.tv/Lirik/videos", { channel: "lirik" });
  eq("https://www.twitch.tv/lirik/video/2972277360", { vod: "2972277360" });
  eq("https://twitchtracker.com/lirik/streams/322110892256", { channel: "lirik", stream: "322110892256" });
  eq("https://streamscharts.com/channels/lirik/streams/322110892256", { channel: "lirik", stream: "322110892256" });
  eq("lirik", { channel: "lirik" });
  eq("https://www.twitch.tv/", null);
  eq("https://www.twitch.tv/directory/following", null);
  eq("", null);
});
test("parsePreview reads both URL styles", () => {
  const want = { host: "d2vi6trrdongqn", path: "821d3127aadc7ecf3949_some_name_322110892256_1798563996", streamId: "322110892256", start: 1798563996 };
  assert.deepEqual(L.parsePreview(`https://d2vi6trrdongqn.cloudfront.net/${want.path}/storyboards/1-strip-0.jpg`), want);
  assert.deepEqual(L.parsePreview(null, `https://static-cdn.jtvnw.net/cf_vods/d2vi6trrdongqn/${want.path}//thumb/thumb0-320x180.jpg`), want);
  assert.equal(L.parsePreview("https://vod-secure.twitch.tv/_404/404_processing_320x180.png"), null);
});
test("parsePlaylist handles fMP4, TS and muted names", () => {
  const p = L.parsePlaylist('#EXTM3U\n#EXT-X-MAP:URI="init-0.mp4"\n#EXTINF:10.000,\n0.mp4\n#EXTINF:4.5,\n1-unmuted.mp4\n#EXT-X-ENDLIST\n', "https://x.test/a/720p60/index-dvr.m3u8");
  assert.equal(p.segments[1].url, "https://x.test/a/720p60/1-muted.mp4");
  assert.equal(p.segments[1].init, "https://x.test/a/720p60/init-0.mp4");
  assert.equal(p.total, 14.5);
  assert.ok(p.ended);
  assert.equal(L.selectSegments(p.segments, 10, 12).length, 1);
});
test("times and names", () => {
  assert.equal(L.parseTime("1:02:03"), 3723);
  assert.equal(L.parseTime("1h2m3s"), 3723);
  assert.ok(Number.isNaN(L.parseTime("abc")) && Number.isNaN(L.parseTime("")));
  assert.equal(L.fmtTime(3723), "01:02:03");
  assert.equal(L.safeName('a/b:c?"d" .'), "a b c d");
});
test("mergeStreams marks unlisted streams and the live one", () => {
  const rows = L.mergeStreams(
    [{ streamId: "3", start: 3000 }, { streamId: "2", start: 2000 }, { streamId: "1", start: 1000 }],
    [{ id: "v2", streamId: "2", start: 2004, title: "t" }, { id: "v3", start: 3010 }],
    { streamId: "3", vodId: "v3", start: 3000 });
  assert.deepEqual(rows.map((r) => [r.streamId, r.vod?.id, !!r.live]), [["3", "v3", true], ["2", "v2", false], ["1", undefined, false]]);
});
test("a published VOD replaces an end-only row", () => {
  const [row, ...rest] = L.mergeStreams([{ streamId: "1", start: 9000, endOnly: true }], [{ id: "v", streamId: "1", start: 1000 }], null);
  assert.deepEqual([row.start, row.endOnly, rest.length], [1000, false, 0]);
});
