// Shirox adapter for Anidap's publicly accessible catalogue and player endpoints.
// No account credentials, embedded ads, proxy rewrites, or access-control bypasses.
var ANIDAP_AUDIO = "dub";
var ANIDAP_SITE = "https://anidap.lol";
var ANIDAP_PLAYER = "https://chad.anidap.lol/rest/api";

async function anidapJSON(url, body) {
    var options = { headers: { "Accept": "application/json" } };
    if (body) { options.method = "POST"; options.headers["Content-Type"] = "application/json"; options.body = JSON.stringify(body); }
    var response;
    for (var attempt = 0; attempt < 2; attempt++) {
        try { response = await fetchv2(url, options); }
        catch (error) { if (attempt === 0) continue; throw new Error("Anidap network request failed. Try again shortly."); }
        if (attempt === 0 && [502, 503, 504].indexOf(Number(response.status)) >= 0) continue;
        break;
    }
    if (response.status && (response.status < 200 || response.status >= 300)) {
        throw new Error("Anidap returned HTTP " + response.status + ". Open the site to check availability.");
    }
    // Parse text in JS: malformed native json() can escape Shirox's Promise error handling.
    var data;
    try { data = JSON.parse(await response.text()); }
    catch (_) { throw new Error("Anidap returned a page instead of JSON. Check source availability or verification in Shirox."); }
    if (!data || typeof data !== "object") throw new Error("Anidap returned invalid data.");
    if (data.errors && data.errors.length) throw new Error("Anidap: " + data.errors[0].message);
    return data;
}
function anidapID(url) {
    var match = String(url).match(/^https:\/\/anidap\.lol\/(?:anime|watch)\/([A-Za-z0-9_-]+)(?:[?#]|$)/);
    if (!match) throw new Error("Invalid Anidap title URL.");
    return match[1];
}
async function searchResults(keyword) {
    var filter = { isAdult: false };
    if (String(keyword || "").trim()) filter.query = String(keyword).trim();
    var data = await anidapJSON("https://graphql.anidap.lol/graphql", {
        query: "query CatalogAnime($filter: AnimeCatalogFilterInput, $limit: Int) { catalogAnime(filter: $filter, limit: $limit) { items { id titleRomaji titleEnglish coverImage } } }",
        variables: { filter: filter, limit: 30 }
    });
    var items = data.data && data.data.catalogAnime && data.data.catalogAnime.items;
    if (!Array.isArray(items)) throw new Error("Anidap catalogue format changed.");
    // The catalogue can rank spin-off movies above the series itself ("naruto shippuden").
    // Lift exact title matches to the top; everything else keeps the server's order.
    function plain(value) { return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(); }
    var wanted = plain(filter.query);
    items = items.filter(function (item) { return item && item.id && (item.titleEnglish || item.titleRomaji); });
    if (wanted) {
        var exact = items.filter(function (item) { return plain(item.titleEnglish) === wanted || plain(item.titleRomaji) === wanted; });
        items = exact.concat(items.filter(function (item) { return exact.indexOf(item) < 0; }));
    }
    return JSON.stringify(items.map(function (item) {
        var cover = item.coverImage || {};
        return { title: item.titleEnglish || item.titleRomaji, image: cover.extraLarge || cover.large || cover.medium || "", href: ANIDAP_SITE + "/anime/" + encodeURIComponent(item.id) };
    }));
}
async function extractDetails(url) {
    var id = anidapID(url);
    var response = await anidapJSON("https://graphql.anidap.lol/graphql", {
        query: "query CatalogAnime($filter: AnimeCatalogFilterInput, $limit: Int) { catalogAnime(filter: $filter, limit: $limit) { items { id description titleEnglish titleRomaji titles seasonYear } } }",
        variables: { filter: { ids: [id] }, limit: 1 }
    });
    var items = response.data && response.data.catalogAnime && response.data.catalogAnime.items;
    if (!Array.isArray(items) || !items.length || items[0].id !== id) {
        throw new Error("Anidap title details are unavailable.");
    }
    var item = items[0];
    var aliases = [item.titleEnglish, item.titleRomaji];
    if (item.titles) {
        aliases.push(item.titles.ja, item.titles["x-jat"]);
    }
    aliases = aliases.filter(function(value, index, all) {
        return typeof value === "string" && value.length && all.indexOf(value) === index;
    });
    var description = String(item.description || "").replace(/<br\s*\/?\s*>/gi, "\n").replace(/<[^>]+>/g, "");
    description = description.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, " ");
    return JSON.stringify([{description: description || "N/A", aliases: aliases.join(" / ") || "N/A", airdate: item.seasonYear ? String(item.seasonYear) : "N/A"}]);
}

async function extractEpisodes(url) {
    var id = anidapID(url);
    var result = await anidapJSON(ANIDAP_PLAYER + "/episodes?id=" + encodeURIComponent(id));
    var episodes = Array.isArray(result) ? result : result.data;
    if (!Array.isArray(episodes)) throw new Error("Anidap episode format changed.");
    var seen = {};
    return JSON.stringify(episodes.filter(function (ep) {
        if (!ep || ep.number === null || ep.number === undefined || ep.number === "" || typeof ep.number === "boolean") return false;
        var number = Number(ep.number), available = ep[ANIDAP_AUDIO === "dub" ? "hasDub" : "hasSub"];
        if (!isFinite(number) || number < 0 || seen[number] || available === false || available === 0 || available === "false") return false;
        seen[number] = true; return true;
    }).map(function (ep) {
        return { number: Number(ep.number), href: ANIDAP_SITE + "/watch/" + encodeURIComponent(id) + "?ep=" + encodeURIComponent(Number(ep.number)) + "&type=" + ANIDAP_AUDIO };
    }).sort(function (a,b) { return a.number - b.number; }));
}
// JavaScriptCore in Shirox has no URL class, so playlist references are resolved here.
function anidapResolve(ref, base) {
    ref = String(ref).trim();
    if (/^https?:\/\//i.test(ref)) return ref;
    var origin = String(base).match(/^https?:\/\/[^\/?#]+/i);
    if (!origin) return null;
    origin = origin[0];
    if (ref.indexOf("//") === 0) return origin.split(":")[0] + ":" + ref;
    var split = ref.match(/^([^?#]*)(.*)$/), path = split[1], rest = split[2];
    if (path.charAt(0) !== "/") {
        var dir = String(base).replace(/[?#].*$/, "").slice(origin.length);
        path = dir.slice(0, dir.lastIndexOf("/") + 1) + path;
    }
    var out = [];
    path.split("/").forEach(function(part, index) {
        if (part === "..") { if (out.length > 1) out.pop(); }
        else if (part !== "." && (part !== "" || index === 0)) out.push(part);
    });
    if (/\/$/.test(path)) out.push("");
    return origin + out.join("/") + rest;
}
function anidapFirstURI(playlist, base) {
    var lines = String(playlist).split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
        var line = lines[i].trim();
        if (line && line.charAt(0) !== "#") return anidapResolve(line, base);
    }
    return null;
}
function anidapHeaders(headers, extra) {
    var out = {}, key;
    for (key in headers || {}) out[key] = headers[key];
    for (key in extra || {}) out[key] = extra[key];
    return out;
}
async function anidapGet(url, headers) {
    var response = await fetchv2(url, { headers: anidapHeaders(headers) });
    if (response.status && response.status !== 200 && response.status !== 206) return null;
    return String(await response.text());
}
// A CDN can serve the playlist while refusing the video itself, which AVPlayer reports only
// as a stalled player. Follow the first variant to its first segment and ask for a few bytes.
async function anidapPlayable(url, headers) {
    try {
        var text = await anidapGet(url, headers);
        if (!text || !/^\s*#EXTM3U/.test(text)) return false;
        if (/#EXT-X-STREAM-INF/.test(text)) {
            url = anidapFirstURI(text.replace(/#EXT-X-MEDIA:[^\n]*/g, ""), url);
            text = url && await anidapGet(url, headers);
            if (!text || !/^\s*#EXTM3U/.test(text)) return false;
        }
        var map = text.match(/#EXT-X-MAP:[^\n]*URI="([^"]+)"/);
        var segment = map ? anidapResolve(map[1], url) : anidapFirstURI(text, url);
        if (!segment) return false;
        var body = await anidapGet(segment, anidapHeaders(headers, { Range: "bytes=0-1023" }));
        return body !== null && !/^\s*</.test(body.slice(0, 64));
    } catch (_) { return false; }
}
function anidapIsSubtitle(text) {
    return /^\uFEFF?\s*(WEBVTT|\[Script Info\]|\d+\s*\r?\n\s*\d\d:\d\d)/i.test(String(text || ""));
}
// Providers mix in tracks from other CDNs: those want their own site's Referer, not the
// stream's. Find headers that work once per host and drop tracks no candidate can load.
async function anidapSubtitles(tracks, headers) {
    var known = ["https://megaplay.buzz/", "https://zokoanime.video/", "https://kickass-anime.ru/"];
    var list = [];
    tracks.forEach(function(t) {
        if (!t || typeof t !== "object") return;
        // Some providers send "https:///host/...": repair the extra slash rather than lose the track.
        var link = String(t.url || t.file || "").trim().replace(/^https:\/{3,}/i, "https://");
        var host = link.match(/^https:\/\/([^\/?#]+)/), title = String(t.label || t.lang || "").trim();
        if (!host || !title || t.kind === "thumbnails" || /thumbnails?\.vtt(?:[?#]|$)/i.test(link) || /^thumbnails?$/i.test(title)) return;
        list.push({ title: title, url: link, isDefault: t.default === true, host: host[1] });
    });
    var hosts = [];
    list.forEach(function(t) { if (hosts.indexOf(t.host) < 0) hosts.push(t.host); });
    var found = {};
    await Promise.all(hosts.slice(0, 5).map(async function(host) {
        var sample = list.filter(function(t) { return t.host === host; })[0];
        var candidates = [headers].concat(known.map(function(site) { return { Referer: site }; }));
        candidates.push({ Referer: "https://" + host.split(".").slice(-2).join(".") + "/" }, {});
        for (var c = 0; c < candidates.length; c++) {
            try {
                var text = await anidapGet(sample.url, anidapHeaders(candidates[c], { Range: "bytes=0-255" }));
                if (anidapIsSubtitle(text)) { found[host] = candidates[c]; return; }
            } catch (_) {}
        }
    }));
    function rank(t) { return (/english/i.test(t.title) ? 100 : 0) + (/^english$/i.test(t.title) ? 10 : 0) + (t.isDefault ? 20 : 0); }
    return list.filter(function(t) { return found[t.host]; }).sort(function(a, b) { return rank(b) - rank(a); }).map(function(t) {
        return { title: t.title, url: t.url, headers: anidapHeaders(found[t.host]) };
    });
}
async function extractStreamUrl(url) {
    var id = anidapID(url);
    var match = String(url).match(/[?&]ep=([0-9]+(?:\.[0-9]+)?)(?:&|$)/);
    if (!match) throw new Error("Missing Anidap episode number.");
    var ep = match[1];
    var servers = await anidapJSON(ANIDAP_PLAYER + "/servers?id=" + encodeURIComponent(id) + "&epNum=" + ep);
    var providers = servers[ANIDAP_AUDIO === "dub" ? "dubProviders" : "subProviders"] || [];
    if (!Array.isArray(providers)) throw new Error("Anidap provider list format changed.");
    providers = providers.filter(function(p) { return p && (typeof p === "string" || typeof p.id === "string"); });
    providers = providers.slice().sort(function(a,b) { return (b.default ? 1 : 0) - (a.default ? 1 : 0); });
    var lastError = "No providers available for " + ANIDAP_AUDIO + ".";
    for (var i=0; i < Math.min(providers.length, 4); i++) {
        var provider = typeof providers[i] === "string" ? providers[i] : providers[i].id;
        if (!provider) continue;
        try {
            var response = await anidapJSON(ANIDAP_PLAYER + "/sources?id=" + encodeURIComponent(id) + "&epNum=" + ep + "&type=" + ANIDAP_AUDIO + "&providerId=" + encodeURIComponent(provider));
            var data = response.data || response;
            var sources = Array.isArray(data.sources) ? data.sources : [];
            var headers = data.headers && typeof data.headers === "object" ? data.headers : {};
            var streams = [];
            for (var sourceIndex = 0; sourceIndex < Math.min(sources.length, 8); sourceIndex++) {
                var s = sources[sourceIndex];
                if (!s || typeof s.url !== "string" || !/^https:\/\//.test(s.url) || !(/mpegurl|video\//i.test(s.type || "") || /\.(m3u8|mp4|m4v)(?:[?#]|$)/i.test(s.url))) continue;
                if ((/mpegurl/i.test(s.type || "") || /\.m3u8(?:[?#]|$)/i.test(s.url)) && !(await anidapPlayable(s.url, headers))) continue;
                streams.push({ title: "Anidap " + ANIDAP_AUDIO.toUpperCase() + " · " + provider + " · " + (s.quality || "Auto"), streamUrl: s.url, headers: headers });
            }
            if (!streams.length) throw new Error("Provider " + provider + " has no playable stream.");
            var tracks = Array.isArray(data.tracks) ? data.tracks : Array.isArray(data.subtitles) ? data.subtitles : [];
            // Subtitles are optional: a problem with them must not discard a playable video.
            var subtitles = [];
            try { subtitles = await anidapSubtitles(tracks, headers); } catch (_) {}
            var result = { streams: streams, allSubtitles: subtitles };
            // A default subtitle also makes Shirox prefer Japanese audio, so only SUB sets one.
            var english = subtitles.filter(function(t) { return /english/i.test(t.title); })[0];
            if (ANIDAP_AUDIO === "sub" && english) { result.subtitle = english.url; result.subtitleHeaders = english.headers; }
            return JSON.stringify(result);
        } catch (error) { lastError = String(error.message || error); }
    }
    throw new Error("Anidap playback unavailable: " + lastError);
}
