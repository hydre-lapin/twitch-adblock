// ==UserScript==
// @name         Twitch Ad Solutions (VAFT) - Userscript
// @namespace    https://github.com/hydre-lapin/twitch-adblock
// @version      3.0.1
// @description  Twitch ad bypass with multi-platform backup streams and playback recovery
// @match        https://*.twitch.tv/*
// @run-at       document-start
// @grant        none
// @inject-into  page
// @downloadURL  https://raw.githubusercontent.com/hydre-lapin/twitch-adblock/main/vaft.user.js
// @updateURL    https://raw.githubusercontent.com/hydre-lapin/twitch-adblock/main/vaft.user.js
// ==/UserScript==

(function () {
    if (!/(^|\.)twitch\.tv$/.test(window.location.hostname)) {
        return;
    }
    'use strict';

    const ourTwitchAdSolutionsVersion = 38;
    const globalContext = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
    if (typeof globalContext.twitchAdSolutionsVersion !== 'undefined' && globalContext.twitchAdSolutionsVersion >= ourTwitchAdSolutionsVersion) {
        console.log(`[VAFT] Skipping as another version is already active (${globalContext.twitchAdSolutionsVersion})`);
        return;
    }
    window.twitchAdSolutionsVersion = ourTwitchAdSolutionsVersion;
    if (typeof unsafeWindow !== 'undefined') {
        try { unsafeWindow.twitchAdSolutionsVersion = ourTwitchAdSolutionsVersion; } catch {}
    }

    function declareOptions(scope) {
        scope.AdSignifier = 'stitched';
        scope.ClientID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';
        scope.PlaybackAccessTokenSha256 = 'ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9';
        scope.BackupPlayerTypes = [
            'site-PS4',
            // Alternate platform feeds can remain clean when Twitch stitches ads into web feeds.
            'site-IOS',
            'embed',
            'popout',
            'autoplay',
            'site-android',
            // Final low-resolution fallback used by Twitch's mini player.
            'picture-by-picture',
            'picture-by-picture-android'
        ];
        scope.FallbackPlayerType = 'embed';
        scope.ForceAccessTokenPlayerType = 'popout';
        scope.SkipPlayerReloadOnHevc = false;
        scope.AlwaysReloadPlayerOnAd = false;
        scope.ReloadPlayerAfterAd = false; // Seamless playback without black screen reload
        scope.ShowAdBlockBanner = true; // Discreet glowing dot indicator during ads
        scope.PlayerReloadMinimalRequestsTime = 1500;
        scope.PlayerReloadMinimalRequestsPlayerIndex = scope.BackupPlayerTypes.indexOf('autoplay');
        scope.AdBreakStartedAt = 0;
        scope.LastBackupRefreshAt = 0;
        scope.BackupRefreshCursor = 0;
        scope.FreshProbeDelay = 60000;
        scope.FreshProbeInterval = 15000;
        scope.BackupSessionMaxAge = 600000;
        scope.HasTriggeredPlayerReload = false;
        scope.StreamInfos = new Map();
        scope.StreamInfosByUrl = new Map();
        scope.GQLDeviceID = null;
        scope.ClientVersion = null;
        scope.ClientSession = null;
        scope.ClientIntegrityHeader = null;
        scope.AuthorizationHeader = undefined;
        scope.SimulatedAdsDepth = 0;
        scope.PlayerBufferingFix = true;
        scope.PlayerBufferingDelay = 1000;
        scope.PlayerBufferingSameStateCount = 4;
        scope.PlayerBufferingDangerZone = 0.3;
        scope.PlayerBufferingDoPlayerReload = false;
        scope.PlayerBufferingMinRepeatDelay = 12000;
        scope.PlayerBufferingPrerollCheckEnabled = true;
        scope.PlayerBufferingPrerollCheckOffset = 3;
        scope.V2API = false;
        scope.IsAdStrippingEnabled = true;
        scope.AdSegmentCache = new Map();
        scope.AllSegmentsAreAdSegments = false;
    }

    let isActivelyStrippingAds = false;
    let localStorageHookFailed = false;
    const twitchWorkers = [];
    const workerStringConflicts = [
        'twitch',
        'isVariantA'
    ];
    const workerStringAllow = [];
    const workerStringReinsert = [
        'isVariantA',
        'besuper/',
        '${patch_url}'
    ];

    function getCleanWorker(worker) {
        let root = null;
        let parent = null;
        let proto = worker;
        while (proto) {
            const workerString = proto.toString();
            if (workerStringConflicts.some((x) => workerString.includes(x)) && !workerStringAllow.some((x) => workerString.includes(x))) {
                if (parent !== null) {
                    Object.setPrototypeOf(parent, Object.getPrototypeOf(proto));
                }
            } else {
                if (root === null) {
                    root = proto;
                }
                parent = proto;
            }
            proto = Object.getPrototypeOf(proto);
        }
        return root || worker;
    }

    function getWorkersForReinsert(worker) {
        const result = [];
        let proto = worker;
        while (proto) {
            const workerString = proto.toString();
            if (workerStringReinsert.some((x) => workerString.includes(x))) {
                result.push(proto);
            }
            proto = Object.getPrototypeOf(proto);
        }
        return result;
    }

    function reinsertWorkers(worker, reinsert) {
        let parent = worker;
        for (let i = 0; i < reinsert.length; i++) {
            Object.setPrototypeOf(reinsert[i], parent);
            parent = reinsert[i];
        }
        return parent;
    }

    function isValidWorker(worker) {
        if (!worker || typeof worker.toString !== 'function') return false;
        const workerString = worker.toString();
        return !workerStringConflicts.some((x) => workerString.includes(x))
            || workerStringAllow.some((x) => workerString.includes(x))
            || workerStringReinsert.some((x) => workerString.includes(x));
    }

    function hookWindowWorker() {
        const reinsert = getWorkersForReinsert(window.Worker);
        const CleanWorker = getCleanWorker(window.Worker) || window.Worker;

        const newWorker = class Worker extends CleanWorker {
            constructor(twitchBlobUrl, options) {
                let isTwitchWorker = false;
                try {
                    const urlStr = String(twitchBlobUrl || '');
                    isTwitchWorker = urlStr.includes('twitch.tv') || urlStr.startsWith('blob:') || !urlStr.startsWith('http');
                } catch { }

                if (!isTwitchWorker) {
                    super(twitchBlobUrl, options);
                    return;
                }

                console.log('[VAFT] Hooked Twitch Web Worker:', String(twitchBlobUrl).substring(0, 40));

                const newBlobStr = `
                    const pendingFetchRequests = new Map();
                    ${stripAdSegments.toString()}
                    ${getStreamUrlForResolution.toString()}
                    ${getStreamResolutionForUrl.toString()}
                    ${processM3U8.toString()}
                    ${hookWorkerFetch.toString()}
                    ${declareOptions.toString()}
                    ${getAccessToken.toString()}
                    ${gqlRequest.toString()}
                    ${parseAttributes.toString()}
                    ${getWasmWorkerJs.toString()}
                    ${getServerTimeFromM3u8.toString()}
                    ${replaceServerTimeInM3u8.toString()}

                    declareOptions(self);
                    GQLDeviceID = ${JSON.stringify(GQLDeviceID || null)};
                    AuthorizationHeader = ${JSON.stringify(AuthorizationHeader || null)};
                    ClientIntegrityHeader = ${JSON.stringify(ClientIntegrityHeader || null)};
                    ClientVersion = ${JSON.stringify(ClientVersion || null)};
                    ClientSession = ${JSON.stringify(ClientSession || null)};
                    PlaybackAccessTokenSha256 = ${JSON.stringify(PlaybackAccessTokenSha256 || 'ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9')};

                    self.addEventListener('message', function(e) {
                        if (!e || !e.data) return;
                        const { key, value } = e.data;
                        if (key === 'UpdateClientVersion') {
                            ClientVersion = value;
                        } else if (key === 'UpdateClientSession') {
                            ClientSession = value;
                        } else if (key === 'UpdateClientId') {
                            ClientID = value;
                        } else if (key === 'UpdateDeviceId') {
                            GQLDeviceID = value;
                        } else if (key === 'UpdateClientIntegrityHeader') {
                            ClientIntegrityHeader = value;
                        } else if (key === 'UpdateAuthorizationHeader') {
                            AuthorizationHeader = value;
                        } else if (key === 'UpdatePlaybackAccessTokenSha256') {
                            PlaybackAccessTokenSha256 = value;
                        } else if (key === 'FetchResponse') {
                            const responseData = value;
                            if (responseData && pendingFetchRequests.has(responseData.id)) {
                                const { resolve, reject } = pendingFetchRequests.get(responseData.id);
                                pendingFetchRequests.delete(responseData.id);
                                if (responseData.error) {
                                    reject(new Error(responseData.error));
                                } else {
                                    const response = new Response(responseData.body, {
                                        status: responseData.status,
                                        statusText: responseData.statusText,
                                        headers: responseData.headers
                                    });
                                    resolve(response);
                                }
                            }
                        } else if (key === 'TriggeredPlayerReload') {
                            HasTriggeredPlayerReload = true;
                        } else if (key === 'SimulateAds') {
                            SimulatedAdsDepth = value;
                            console.log('[VAFT] SimulatedAdsDepth: ' + SimulatedAdsDepth);
                        } else if (key === 'AllSegmentsAreAdSegments') {
                            AllSegmentsAreAdSegments = !AllSegmentsAreAdSegments;
                            console.log('[VAFT] AllSegmentsAreAdSegments: ' + AllSegmentsAreAdSegments);
                        }
                    });

                    hookWorkerFetch();
                    try {
                        const workerString = getWasmWorkerJs(${JSON.stringify(twitchBlobUrl)});
                        (0, eval)(workerString);
                    } catch (err) {
                        try {
                            importScripts(${JSON.stringify(twitchBlobUrl)});
                        } catch (err2) {
                            console.error('[VAFT] Failed to execute worker script:', err2);
                        }
                    }
                `;

                super(URL.createObjectURL(new Blob([newBlobStr], { type: 'application/javascript' })), options);
                twitchWorkers.push(this);

                this.addEventListener('message', (e) => {
                    if (!e || !e.data) return;
                    if (e.data.key === 'UpdateAdBlockBanner') {
                        updateAdblockBanner(e.data);
                    } else if (e.data.key === 'PauseResumePlayer') {
                        doTwitchPlayerTask(true, false);
                    } else if (e.data.key === 'ReloadPlayer') {
                        doTwitchPlayerTask(false, true);
                    }
                });

                this.addEventListener('message', async (event) => {
                    if (event?.data?.key === 'FetchRequest') {
                        const fetchRequest = event.data.value;
                        const responseData = await handleWorkerFetchRequest(fetchRequest);
                        this.postMessage({
                            key: 'FetchResponse',
                            value: responseData
                        });
                    }
                });
            }
        };

        let workerInstance = reinsertWorkers(newWorker, reinsert);
        const targetWindows = [window];
        if (typeof unsafeWindow !== 'undefined' && unsafeWindow !== window) {
            targetWindows.push(unsafeWindow);
        }

        for (const targetWin of targetWindows) {
            try {
                Object.defineProperty(targetWin, 'Worker', {
                    get: function () {
                        return workerInstance;
                    },
                    set: function (value) {
                        if (isValidWorker(value)) {
                            workerInstance = value;
                        } else {
                            console.log('[VAFT] Attempt to override Worker with untrusted instance denied');
                        }
                    },
                    configurable: true
                });
            } catch (e) {
                try { targetWin.Worker = workerInstance; } catch {}
            }
        }
    }

    function getWasmWorkerJs(twitchBlobUrl) {
        try {
            const req = new XMLHttpRequest();
            req.open('GET', twitchBlobUrl, false);
            req.overrideMimeType('text/javascript');
            req.send();
            return req.responseText;
        } catch (err) {
            console.error('[VAFT] Failed to fetch wasm worker:', err);
            return '';
        }
    }

    function hookWorkerFetch() {
        const realFetch = fetch;
        const blankSegmentDataUrl = 'data:video/mp4;base64,AAAAKGZ0eXBtcDQyAAAAAWlzb21tcDQyZGFzaGF2YzFpc282aGxzZgAABEltb292AAAAbG12aGQAAAAAAAAAAAAAAAAAAYagAAAAAAABAAABAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADAAABqHRyYWsAAABcdGtoZAAAAAMAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAURtZGlhAAAAIG1kaGQAAAAAAAAAAAAAAAAAALuAAAAAAFXEAAAAAAAtaGRscgAAAAAAAAAAc291bgAAAAAAAAAAAAAAAFNvdW5kSGFuZGxlcgAAAADvbWluZgAAABBzbWhkAAAAAAAAAAAAAAAkZGluZgAAABxkcmVmAAAAAAAAAAEAAAAMdXJsIAAAAAEAAACzc3RibAAAAGdzdHNkAAAAAAAAAAEAAABXbXA0YQAAAAAAAAABAAAAAAAAAAAAAgAQAAAAALuAAAAAAAAzZXNkcwAAAAADgICAIgABAASAgIAUQBUAAAAAAAAAAAAAAAWAgIACEZAGgICAAQIAAAAQc3R0cwAAAAAAAAAAAAAAEHN0c2MAAAAAAAAAAAAAABRzdHN6AAAAAAAAAAAAAAAAAAAAEHN0Y28AAAAAAAAAAAAAAeV0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAACAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAoAAAAFoAAAAAAGBbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAA9CQAAAAABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABLG1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAOxzdGJsAAAAoHN0c2QAAAAAAAAAAQAAAJBhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAoABaABIAAAASAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGP//AAAAOmF2Y0MBTUAe/+EAI2dNQB6WUoFAX/LgLUBAQFAAAD6AAA6mDgAAHoQAA9CW7y4KAQAEaOuPIAAAABBzdHRzAAAAAAAAAAAAAAAQc3RzYwAAAAAAAAAAAAAAFHN0c3oAAAAAAAAAAAAAAAAAAAAQc3RjbwAAAAAAAAAAAAAASG12ZXgAAAAgdHJleAAAAAAAAAABAAAAAQAAAC4AAAAAAoAAAAAAACB0cmV4AAAAAAAAAAIAAAABAACCNQAAAAACQAAA';

        fetch = async function (url, options) {
            if (typeof url === 'string') {
                if (AdSegmentCache.has(url)) {
                    return realFetch(blankSegmentDataUrl, options);
                }

                const cleanUrl = url.trimEnd();
                if (cleanUrl.includes('/channel/hls/') && !cleanUrl.includes('picture-by-picture')) {
                    V2API = cleanUrl.includes('/api/v2/');

                    let channelName = null;
                    try {
                        const parsedUrl = new URL(url);
                        const match = parsedUrl.pathname.match(/([^\/]+)(?=\.\w+$)/);
                        if (match) channelName = match[0];
                    } catch {}

                    let finalUrl = url;
                    if (ForceAccessTokenPlayerType) {
                        try {
                            const tempUrl = new URL(url);
                            tempUrl.searchParams.delete('parent_domains');
                            finalUrl = tempUrl.toString();
                        } catch {}
                    }

                    try {
                        const response = await realFetch(finalUrl, options);
                        if (response && response.status === 200 && channelName) {
                            const encodingsM3u8 = await response.text();
                            const serverTime = getServerTimeFromM3u8(encodingsM3u8);

                            let streamInfo = StreamInfos instanceof Map ? StreamInfos.get(channelName) : StreamInfos[channelName];
                            if (streamInfo && streamInfo.EncodingsM3U8) {
                                const m3u8Match = streamInfo.EncodingsM3U8.match(/^https?:.*\.m3u8/m);
                                if (m3u8Match) {
                                    try {
                                        const testResp = await realFetch(m3u8Match[0]);
                                        if (testResp.status !== 200) {
                                            streamInfo = null;
                                        }
                                    } catch {
                                        streamInfo = null;
                                    }
                                }
                            }

                            if (!streamInfo || !streamInfo.EncodingsM3U8) {
                                streamInfo = {
                                    ChannelName: channelName,
                                    CreatedAt: Date.now(),
                                    IsShowingAd: false,
                                    LastPlayerReload: 0,
                                    EncodingsM3U8: encodingsM3u8,
                                    ModifiedM3U8: null,
                                    IsUsingModifiedM3U8: false,
                                    UsherParams: (new URL(cleanUrl)).search,
                                    RequestedAds: new Set(),
                                    Urls: {},
                                    ResolutionList: [],
                                    BackupEncodingsM3U8Cache: {},
                                    BackupSessionStartedAt: {},
                                    AdLadenBackupTypes: new Set(),
                                    AdBreakStartedAt: 0,
                                    LastBackupRefreshAt: 0,
                                    BackupRefreshCursor: 0,
                                    ActiveBackupPlayerType: null,
                                    IsMidroll: false,
                                    IsStrippingAdSegments: false,
                                    NumStrippedAdSegments: 0
                                };

                                if (StreamInfos instanceof Map) {
                                    StreamInfos.set(channelName, streamInfo);
                                } else {
                                    StreamInfos[channelName] = streamInfo;
                                }

                                const lines = encodingsM3u8.replace(/\r/g, '').split('\n');
                                for (let i = 0; i < lines.length - 1; i++) {
                                    if (lines[i].startsWith('#EXT-X-STREAM-INF') && lines[i + 1].includes('.m3u8')) {
                                        const attributes = parseAttributes(lines[i]);
                                        const resolution = attributes['RESOLUTION'];
                                        if (resolution) {
                                            const streamUrl = lines[i + 1].trim();
                                            const resolutionInfo = {
                                                Resolution: resolution,
                                                FrameRate: attributes['FRAME-RATE'] || 30,
                                                Codecs: attributes['CODECS'] || 'avc1',
                                                Url: streamUrl
                                            };
                                            streamInfo.Urls[streamUrl] = resolutionInfo;
                                            streamInfo.ResolutionList.push(resolutionInfo);

                                            if (StreamInfosByUrl instanceof Map) {
                                                StreamInfosByUrl.set(streamUrl, streamInfo);
                                            } else {
                                                StreamInfosByUrl[streamUrl] = streamInfo;
                                            }
                                        }
                                    }
                                }

                                const nonHevcResolutionList = streamInfo.ResolutionList.filter((el) => el.Codecs.startsWith('avc') || el.Codecs.startsWith('av0'));
                                if (AlwaysReloadPlayerOnAd || (nonHevcResolutionList.length > 0 && streamInfo.ResolutionList.some((el) => el.Codecs.startsWith('hev') || el.Codecs.startsWith('hvc')) && !SkipPlayerReloadOnHevc)) {
                                    if (nonHevcResolutionList.length > 0) {
                                        for (let i = 0; i < lines.length - 1; i++) {
                                            if (lines[i].startsWith('#EXT-X-STREAM-INF')) {
                                                const resSettings = parseAttributes(lines[i].substring(lines[i].indexOf(':') + 1));
                                                const codecsKey = 'CODECS';
                                                if (resSettings[codecsKey] && (resSettings[codecsKey].startsWith('hev') || resSettings[codecsKey].startsWith('hvc'))) {
                                                    const oldResolution = resSettings['RESOLUTION'] || '1920x1080';
                                                    const [targetWidth, targetHeight] = oldResolution.split('x').map(Number);
                                                    const newResolutionInfo = [...nonHevcResolutionList].sort((a, b) => {
                                                        const [streamWidthA, streamHeightA] = a.Resolution.split('x').map(Number);
                                                        const [streamWidthB, streamHeightB] = b.Resolution.split('x').map(Number);
                                                        return Math.abs((streamWidthA * streamHeightA) - (targetWidth * targetHeight)) - Math.abs((streamWidthB * streamHeightB) - (targetWidth * targetHeight));
                                                    })[0];

                                                    if (newResolutionInfo) {
                                                        lines[i] = lines[i].replace(/CODECS="[^"]+"/, `CODECS="${newResolutionInfo.Codecs}"`);
                                                        lines[i + 1] = newResolutionInfo.Url + ' '.repeat(i + 1);
                                                    }
                                                }
                                            }
                                        }
                                    }
                                    if (nonHevcResolutionList.length > 0 || AlwaysReloadPlayerOnAd) {
                                        streamInfo.ModifiedM3U8 = lines.join('\n');
                                    }
                                }
                            }

                            streamInfo.LastPlayerReload = Date.now();
                            const targetM3u8 = streamInfo.IsUsingModifiedM3U8 ? streamInfo.ModifiedM3U8 : streamInfo.EncodingsM3U8;
                            return new Response(replaceServerTimeInM3u8(targetM3u8, serverTime), {
                                status: response.status,
                                statusText: response.statusText,
                                headers: response.headers
                            });
                        }
                        return response;
                    } catch (err) {
                        return realFetch(url, options);
                    }
                } else if (cleanUrl.endsWith('.m3u8') || cleanUrl.includes('.m3u8?')) {
                    try {
                        const response = await realFetch(url, options);
                        if (response && response.status === 200) {
                            const text = await response.text();
                            const modified = await processM3U8(cleanUrl, text, realFetch);
                            return new Response(modified, {
                                status: response.status,
                                statusText: response.statusText,
                                headers: response.headers
                            });
                        }
                        return response;
                    } catch (err) {
                        return realFetch(url, options);
                    }
                }
            }
            return realFetch.apply(this, arguments);
        };
    }

    function getServerTimeFromM3u8(m3u8) {
        if (!m3u8) return null;
        const match = m3u8.match(/^#EXT-X-TWITCH-PREFETCH:https:.*_(\d+)_\d+\.ts/m);
        if (match) return match[1];
        const match2 = m3u8.match(/^https:.*_(\d+)_\d+\.ts/m);
        return match2 ? match2[1] : null;
    }

    function replaceServerTimeInM3u8(m3u8, serverTime) {
        if (!m3u8 || !serverTime) return m3u8;
        return m3u8
            .replace(/#EXT-X-TWITCH-PREFETCH:https:(.*_)\d+(_\d+\.ts)/g, `#EXT-X-TWITCH-PREFETCH:https:$1${serverTime}$2`)
            .replace(/https:(.*_)\d+(_\d+\.ts)/g, `https:$1${serverTime}$2`);
    }

    function stripAdSegments(textStr, stripAllSegments, streamInfo) {
        if (!textStr || typeof textStr !== 'string') return textStr;
        let hasStrippedAdSegments = false;
        let inCueOut = false;
        const lines = textStr.replace(/\r/g, '').split('\n');
        const newAdUrl = 'https://twitch.tv';

        for (let i = 0; i < lines.length; i++) {
            let line = lines[i];
            if (line.includes('EXT-X-CUE-OUT')) {
                inCueOut = true;
            } else if (line.includes('EXT-X-CUE-IN')) {
                inCueOut = false;
            }
            line = line
                .replace(/(X-TV-TWITCH-AD-URL=")[^"]*(")/g, `$1${newAdUrl}$2`)
                .replace(/(X-TV-TWITCH-AD-CLICK-TRACKING-URL=")[^"]*(")/g, `$1${newAdUrl}$2`);

            if (i < lines.length - 1 && line.startsWith('#EXTINF')) {
                const segmentUrl = lines[i + 1]?.trim();
                const isLiveSegment = line.includes(',live');
                const hasAdUrlPattern = Boolean(segmentUrl && ['/adsquared/', '/_404/', '/processing'].some(pattern => segmentUrl.includes(pattern)));
                if (segmentUrl && (!isLiveSegment || stripAllSegments || AllSegmentsAreAdSegments || inCueOut || hasAdUrlPattern)) {
                    if (!AdSegmentCache.has(segmentUrl) && streamInfo) streamInfo.NumStrippedAdSegments++;
                    AdSegmentCache.set(segmentUrl, Date.now());
                    hasStrippedAdSegments = true;
                }
            }

            if (line.includes(AdSignifier)) {
                hasStrippedAdSegments = true;
            }
            lines[i] = line;
        }

        if (hasStrippedAdSegments) {
            for (let i = 0; i < lines.length; i++) {
                if (lines[i].startsWith('#EXT-X-TWITCH-PREFETCH:') || lines[i].startsWith('#EXT-X-PRELOAD-HINT:')) {
                    lines[i] = '';
                }
            }
        } else if (streamInfo) {
            streamInfo.NumStrippedAdSegments = 0;
        }

        if (streamInfo) {
            streamInfo.IsStrippingAdSegments = hasStrippedAdSegments;
        }

        const expiryTime = Date.now() - 120000;
        AdSegmentCache.forEach((timestamp, key, map) => {
            if (timestamp < expiryTime) {
                map.delete(key);
            }
        });

        return lines.join('\n');
    }

    function getStreamUrlForResolution(encodingsM3u8, resolutionInfo) {
        if (!encodingsM3u8 || !resolutionInfo?.Resolution) return null;
        const encodingsLines = encodingsM3u8.replace(/\r/g, '').split('\n');
        const [targetWidth, targetHeight] = resolutionInfo.Resolution.split('x').map(Number);
        let matchedResolutionUrl = null;
        let matchedFrameRate = false;
        let closestResolutionUrl = null;
        let closestResolutionDifference = Infinity;

        for (let i = 0; i < encodingsLines.length - 1; i++) {
            if (encodingsLines[i].startsWith('#EXT-X-STREAM-INF') && encodingsLines[i + 1].includes('.m3u8')) {
                const attributes = parseAttributes(encodingsLines[i]);
                const resolution = attributes['RESOLUTION'];
                const frameRate = attributes['FRAME-RATE'];
                if (resolution) {
                    if (resolution === resolutionInfo.Resolution && (!matchedResolutionUrl || (!matchedFrameRate && frameRate === resolutionInfo.FrameRate))) {
                        matchedResolutionUrl = encodingsLines[i + 1].trim();
                        matchedFrameRate = frameRate === resolutionInfo.FrameRate;
                        if (matchedFrameRate) {
                            return matchedResolutionUrl;
                        }
                    }
                    const [width, height] = resolution.split('x').map(Number);
                    const difference = Math.abs((width * height) - (targetWidth * targetHeight));
                    if (difference < closestResolutionDifference) {
                        closestResolutionUrl = encodingsLines[i + 1].trim();
                        closestResolutionDifference = difference;
                    }
                }
            }
        }
        return matchedResolutionUrl || closestResolutionUrl;
    }

    function getStreamResolutionForUrl(encodingsM3u8, streamUrl) {
        if (!encodingsM3u8 || !streamUrl) return null;
        const lines = encodingsM3u8.replace(/\r/g, '').split('\n');
        for (let i = 0; i < lines.length - 1; i++) {
            if (lines[i].startsWith('#EXT-X-STREAM-INF') && lines[i + 1].trim() === streamUrl) {
                return parseAttributes(lines[i])['RESOLUTION'] || null;
            }
        }
        return null;
    }

    async function processM3U8(url, textStr, realFetch) {
        let streamInfo = StreamInfosByUrl instanceof Map ? StreamInfosByUrl.get(url) : StreamInfosByUrl?.[url];
        if (!streamInfo) {
            for (const info of (StreamInfos instanceof Map ? StreamInfos.values() : Object.values(StreamInfos || {}))) {
                if (info?.Urls && info.Urls[url]) {
                    streamInfo = info;
                    if (StreamInfosByUrl instanceof Map) StreamInfosByUrl.set(url, info);
                    break;
                }
            }
        }

        const lines = textStr.replace(/\r/g, '').split('\n');
        const haveAdTags = textStr.includes(AdSignifier) ||
                           textStr.includes('stitched-ad') ||
                           textStr.includes('X-TV-TWITCH-AD') ||
                           textStr.includes('EXT-X-CUE-OUT') ||
                           SimulatedAdsDepth > 0;

        if (!streamInfo) {
            if (haveAdTags) {
                return stripAdSegments(textStr, false, null);
            }
            return textStr;
        }

        if (HasTriggeredPlayerReload) {
            HasTriggeredPlayerReload = false;
            streamInfo.LastPlayerReload = Date.now();
        }

        if (haveAdTags) {
            streamInfo.IsMidroll = textStr.includes('"MIDROLL"') || textStr.includes('"midroll"') || textStr.includes('MIDROLL');
            if (!streamInfo.IsShowingAd) {
                streamInfo.IsShowingAd = true;
                streamInfo.AdBreakStartedAt = Date.now();
                streamInfo.LastBackupRefreshAt = 0;
                streamInfo.BackupRefreshCursor = 0;
                streamInfo.AdLadenBackupTypes = new Set();
                postMessage({
                    key: 'UpdateAdBlockBanner',
                    isMidroll: streamInfo.IsMidroll,
                    hasAds: streamInfo.IsShowingAd,
                    isStrippingAdSegments: false
                });
            }

            if (!streamInfo.IsMidroll) {
                for (let i = 0; i < lines.length; i++) {
                    const line = lines[i];
                    if (line.startsWith('#EXTINF') && lines.length > i + 1) {
                        const nextLine = lines[i + 1]?.trim();
                        if (nextLine && !line.includes(',live') && !line.includes(', live') && !streamInfo.RequestedAds.has(nextLine)) {
                            streamInfo.RequestedAds.add(nextLine);
                            realFetch(nextLine).catch(() => {});
                            break;
                        }
                    }
                }
            }

            const currentResolution = streamInfo.Urls[url];
            if (!currentResolution) {
                return textStr;
            }

            const isHevc = currentResolution.Codecs?.startsWith('hev') || currentResolution.Codecs?.startsWith('hvc');
            if (((isHevc && !SkipPlayerReloadOnHevc) || AlwaysReloadPlayerOnAd) && streamInfo.ModifiedM3U8 && !streamInfo.IsUsingModifiedM3U8) {
                streamInfo.IsUsingModifiedM3U8 = true;
                streamInfo.LastPlayerReload = Date.now();
                postMessage({
                    key: 'ReloadPlayer'
                });
            }

            let backupPlayerType = null;
            let backupM3u8 = null;
            let fallbackM3u8 = null;
            let bestBackupResolutionDifference = Infinity;
            const [targetWidth, targetHeight] = currentResolution.Resolution.split('x').map(Number);
            const targetResolutionArea = targetWidth * targetHeight;
            const playerTypeIndexes = BackupPlayerTypes.map((_, index) => index);

            if (streamInfo.LastPlayerReload > Date.now() - PlayerReloadMinimalRequestsTime) {
                const preferredPlayerTypeIndex = playerTypeIndexes.indexOf(PlayerReloadMinimalRequestsPlayerIndex);
                if (preferredPlayerTypeIndex > 0) {
                    playerTypeIndexes.splice(preferredPlayerTypeIndex, 1);
                    playerTypeIndexes.unshift(PlayerReloadMinimalRequestsPlayerIndex);
                }
            }

            for (const playerTypeIndex of playerTypeIndexes) {
                const playerType = BackupPlayerTypes[playerTypeIndex];
                const isColdStart = Date.now() - (streamInfo.CreatedAt || 0) < 90000;
                if (playerType === 'site-PS4' && streamInfo.IsMidroll && !isColdStart) {
                    continue;
                }
                const realPlayerType = playerType.replace('-CACHED', '');
                const isFullyCachedPlayerType = playerType !== realPlayerType;

                for (let i = 0; i < 2; i++) {
                    let isFreshM3u8 = false;
                    let encodingsM3u8 = streamInfo.BackupEncodingsM3U8Cache[playerType];
                    const backupSessionStartedAt = streamInfo.BackupSessionStartedAt[playerType] || 0;
                    if (encodingsM3u8 && Date.now() - backupSessionStartedAt >= BackupSessionMaxAge) {
                        encodingsM3u8 = null;
                        streamInfo.BackupEncodingsM3U8Cache[playerType] = null;
                        streamInfo.BackupSessionStartedAt[playerType] = 0;
                    }
                    if (!encodingsM3u8) {
                        isFreshM3u8 = true;
                        try {
                            const accessTokenResponse = await getAccessToken(streamInfo.ChannelName, realPlayerType);
                            if (accessTokenResponse && accessTokenResponse.status === 200) {
                                const accessToken = await accessTokenResponse.json();
                                if (accessToken?.data?.streamPlaybackAccessToken) {
                                    const urlInfo = new URL('https://usher.ttvnw.net/api/' + (V2API ? 'v2/' : '') + 'channel/hls/' + streamInfo.ChannelName + '.m3u8' + streamInfo.UsherParams);
                                    urlInfo.searchParams.set('sig', accessToken.data.streamPlaybackAccessToken.signature);
                                    urlInfo.searchParams.set('token', accessToken.data.streamPlaybackAccessToken.value);
                                    const normalizedPlayerType = ['site-ps4', 'site-ios', 'site-android'].includes(realPlayerType.toLowerCase())
                                        ? 'site'
                                        : realPlayerType.toLowerCase() === 'picture-by-picture-android'
                                            ? 'picture-by-picture'
                                            : null;
                                    if (normalizedPlayerType) urlInfo.searchParams.set('player_type', normalizedPlayerType);
                                    const encodingsM3u8Response = await realFetch(urlInfo.href);
                                    if (encodingsM3u8Response.status === 200) {
                                        encodingsM3u8 = streamInfo.BackupEncodingsM3U8Cache[playerType] = await encodingsM3u8Response.text();
                                        streamInfo.BackupSessionStartedAt[playerType] = Date.now();
                                    }
                                }
                            }
                        } catch (err) { }
                    }

                    if (encodingsM3u8) {
                        try {
                            const streamM3u8Url = getStreamUrlForResolution(encodingsM3u8, currentResolution);
                            if (streamM3u8Url) {
                                const streamM3u8Response = await realFetch(streamM3u8Url);
                                if (streamM3u8Response.status === 200) {
                                    const m3u8Text = await streamM3u8Response.text();
                                    if (m3u8Text) {
                                        const hasAdMarkers = m3u8Text.includes(AdSignifier) || m3u8Text.includes('stitched-ad') || m3u8Text.includes('X-TV-TWITCH-AD') || m3u8Text.includes('EXT-X-CUE-OUT');
                                        const isCleanStream = !hasAdMarkers && (SimulatedAdsDepth === 0 || playerTypeIndex >= SimulatedAdsDepth - 1);
                                        streamInfo.AdLadenBackupTypes ||= new Set();
                                        if (hasAdMarkers) {
                                            if (!streamInfo.AdLadenBackupTypes.has(realPlayerType)) {
                                                console.log(`[VAFT] Backup stream (${realPlayerType}) also has ads`);
                                            }
                                            streamInfo.AdLadenBackupTypes.add(realPlayerType);
                                        } else {
                                            streamInfo.AdLadenBackupTypes.delete(realPlayerType);
                                        }
                                        if (isCleanStream) {
                                            if (playerType === FallbackPlayerType) {
                                                fallbackM3u8 = m3u8Text;
                                            }
                                            const selectedResolution = getStreamResolutionForUrl(encodingsM3u8, streamM3u8Url);
                                            const [width, height] = (selectedResolution || '').split('x').map(Number);
                                            const resolutionDifference = width && height ? Math.abs((width * height) - targetResolutionArea) : Infinity;
                                            if (!backupM3u8 || resolutionDifference < bestBackupResolutionDifference) {
                                                backupPlayerType = playerType;
                                                backupM3u8 = m3u8Text;
                                                bestBackupResolutionDifference = resolutionDifference;
                                            }
                                            // An exact resolution match cannot be improved by another backup player.
                                            if (resolutionDifference === 0 || isFullyCachedPlayerType || playerTypeIndex === BackupPlayerTypes.length - 1) {
                                                break;
                                            }
                                        }
                                    }
                                }
                            }
                        } catch (err) { }
                    }

                    if (isFreshM3u8) {
                        break;
                    }
                }
                if (bestBackupResolutionDifference === 0) {
                    break;
                }
            }

            if (!backupM3u8 && fallbackM3u8) {
                backupPlayerType = FallbackPlayerType;
                backupM3u8 = fallbackM3u8;
            }

            const eligibleRefreshTypes = BackupPlayerTypes
                .map(type => type.replace('-CACHED', ''))
                .filter((type, index, list) => list.indexOf(type) === index)
                .filter(type => !(type === 'site-PS4' && streamInfo.IsMidroll && Date.now() - (streamInfo.CreatedAt || 0) >= 90000));
            const allBackupsAdLaden = eligibleRefreshTypes.length > 0 &&
                eligibleRefreshTypes.every(type => streamInfo.AdLadenBackupTypes?.has(type));
            const adBreakDuration = Date.now() - (streamInfo.AdBreakStartedAt || Date.now());
            if (!backupM3u8 && allBackupsAdLaden && adBreakDuration >= FreshProbeDelay &&
                Date.now() - (streamInfo.LastBackupRefreshAt || 0) >= FreshProbeInterval) {
                for (let offset = 0; offset < eligibleRefreshTypes.length; offset++) {
                    const cursor = (streamInfo.BackupRefreshCursor + offset) % eligibleRefreshTypes.length;
                    const refreshType = eligibleRefreshTypes[cursor];
                    if (streamInfo.BackupEncodingsM3U8Cache[refreshType]) {
                        streamInfo.BackupEncodingsM3U8Cache[refreshType] = null;
                        streamInfo.BackupSessionStartedAt[refreshType] = 0;
                        streamInfo.AdLadenBackupTypes.delete(refreshType);
                        streamInfo.BackupRefreshCursor = (cursor + 1) % eligibleRefreshTypes.length;
                        streamInfo.LastBackupRefreshAt = Date.now();
                        console.log(`[VAFT] Refreshing backup session (${refreshType}) after ${Math.round(adBreakDuration / 1000)}s of ads`);
                        break;
                    }
                }
            }

            if (backupM3u8) {
                textStr = backupM3u8;
                if (streamInfo.ActiveBackupPlayerType !== backupPlayerType) {
                    streamInfo.ActiveBackupPlayerType = backupPlayerType;
                    console.log(`[VAFT] Clean stream active (${backupPlayerType}) for ${streamInfo.ChannelName}`);
                }
            }

            const stripHevc = Boolean(isHevc && streamInfo.ModifiedM3U8);
            if (IsAdStrippingEnabled || stripHevc) {
                textStr = stripAdSegments(textStr, stripHevc, streamInfo);
            }
        } else if (streamInfo.IsShowingAd) {
            console.log(`[VAFT] Finished ad block sequence — ${streamInfo.NumStrippedAdSegments} ad segment(s) blanked`);
            streamInfo.IsShowingAd = false;
            streamInfo.IsStrippingAdSegments = false;
            streamInfo.NumStrippedAdSegments = 0;
            streamInfo.ActiveBackupPlayerType = null;
            streamInfo.BackupEncodingsM3U8Cache = {};
            streamInfo.BackupSessionStartedAt = {};
            streamInfo.AdLadenBackupTypes = new Set();
            streamInfo.AdBreakStartedAt = 0;
            streamInfo.LastBackupRefreshAt = 0;
            streamInfo.BackupRefreshCursor = 0;

            if (streamInfo.IsUsingModifiedM3U8 || ReloadPlayerAfterAd) {
                streamInfo.IsUsingModifiedM3U8 = false;
                streamInfo.LastPlayerReload = Date.now();
                postMessage({
                    key: 'ReloadPlayer'
                });
            }
        }

        postMessage({
            key: 'UpdateAdBlockBanner',
            isMidroll: streamInfo.IsMidroll,
            hasAds: streamInfo.IsShowingAd,
            isStrippingAdSegments: streamInfo.IsStrippingAdSegments,
            isCleanStream: Boolean(streamInfo.ActiveBackupPlayerType),
            numStrippedAdSegments: streamInfo.NumStrippedAdSegments
        });

        return textStr;
    }

    function parseAttributes(str) {
        const result = {};
        const matches = str.matchAll(/([A-Z0-9-]+)=("([^"]*)"|([^,]*))/g);
        for (const match of matches) {
            result[match[1]] = match[3] || match[4];
        }
        return result;
    }

    function getAccessToken(channelName, playerType) {
        const normalizedPlayerType = playerType.toLowerCase();
        const isPs4Candidate = normalizedPlayerType === 'site-ps4';
        const isIosCandidate = normalizedPlayerType === 'site-ios';
        const isAndroidSiteCandidate = normalizedPlayerType === 'site-android';
        const isAndroidPipCandidate = normalizedPlayerType === 'picture-by-picture-android';
        const tokenPlayerType = isPs4Candidate || isIosCandidate || isAndroidSiteCandidate
            ? 'site'
            : isAndroidPipCandidate ? 'picture-by-picture' : playerType;
        const body = {
            operationName: 'PlaybackAccessToken',
            variables: {
                isLive: true,
                login: channelName,
                isVod: false,
                vodID: '',
                playerType: tokenPlayerType,
                platform: isPs4Candidate ? 'ps4' : isIosCandidate ? 'ios' : (isAndroidSiteCandidate || isAndroidPipCandidate || playerType === 'autoplay') ? 'android' : 'web'
            },
            extensions: {
                persistedQuery: {
                    version: 1,
                    sha256Hash: PlaybackAccessTokenSha256 || 'ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9'
                }
            }
        };
        return gqlRequest(body, playerType);
    }

    function gqlRequest(body, playerType) {
        if (!GQLDeviceID) {
            GQLDeviceID = '';
            const dcharacters = 'abcdefghijklmnopqrstuvwxyz0123456789';
            for (let i = 0; i < 32; i++) {
                GQLDeviceID += dcharacters.charAt(Math.floor(Math.random() * dcharacters.length));
            }
        }

        const headers = {
            'Client-ID': ClientID,
            'X-Device-Id': GQLDeviceID,
            'Content-Type': 'text/plain;charset=UTF-8'
        };

        if (AuthorizationHeader) headers['Authorization'] = AuthorizationHeader;
        if (ClientIntegrityHeader) headers['Client-Integrity'] = ClientIntegrityHeader;
        if (ClientVersion) headers['Client-Version'] = ClientVersion;
        if (ClientSession) headers['Client-Session-Id'] = ClientSession;

        if (playerType === 'autoplay') {
            headers['X-Device-Id'] = 'twitch-web';
        }

        const fetchRequest = {
            url: 'https://gql.twitch.tv/gql',
            options: {
                method: 'POST',
                headers: headers,
                body: JSON.stringify(body)
            }
        };

        return new Promise((resolve, reject) => {
            const id = Math.random().toString(36).slice(2);
            pendingFetchRequests.set(id, { resolve, reject });
            fetchRequest.id = id;
            postMessage({
                key: 'FetchRequest',
                value: fetchRequest
            });
        });
    }

    let playerForMonitoringBuffering = null;
    const playerBufferState = {
        channelName: null,
        hasStreamStarted: false,
        position: 0,
        bufferedPosition: 0,
        bufferDuration: 0,
        numSame: 0,
        lastFixTime: 0,
        isLive: true
    };

    function monitorPlayerBuffering() {
        if (playerForMonitoringBuffering) {
            try {
                const player = playerForMonitoringBuffering.player;
                const state = playerForMonitoringBuffering.state;
                const videoEl = player?.getHTMLVideoElement?.() || document.querySelector('video');

                if (!player?.core) {
                    playerForMonitoringBuffering = null;
                } else if (state?.props?.content?.type === 'live' && !player.isPaused() && videoEl && !videoEl.ended && playerBufferState.lastFixTime <= Date.now() - PlayerBufferingMinRepeatDelay && !isActivelyStrippingAds) {
                    const m3u8Url = player.core?.state?.path;
                    if (m3u8Url) {
                        try {
                            const fileName = new URL(m3u8Url).pathname.split('/').pop();
                            if (fileName?.endsWith('.m3u8')) {
                                const channelName = fileName.slice(0, -5);
                                if (playerBufferState.channelName !== channelName) {
                                    playerBufferState.channelName = channelName;
                                    playerBufferState.hasStreamStarted = false;
                                    playerBufferState.numSame = 0;
                                }
                            }
                        } catch {}
                    }

                    if (player.getState() === 'Playing' || (videoEl && !videoEl.paused && videoEl.readyState >= 3)) {
                        playerBufferState.hasStreamStarted = true;
                    }

                    const position = player.core?.state?.position ?? videoEl?.currentTime;
                    const bufferedPosition = player.core?.state?.bufferedPosition ?? (videoEl?.buffered?.length ? videoEl.buffered.end(videoEl.buffered.length - 1) : 0);
                    const bufferDuration = player.getBufferDuration ? player.getBufferDuration() : (bufferedPosition - position);

                    if (position !== undefined && bufferedPosition !== undefined) {
                        const isStalled = videoEl.readyState < 3 || player.core?.state?.state === 'Buffering';
                        const isPositionStuck = playerBufferState.position === position && position > 0;

                        if (playerBufferState.hasStreamStarted &&
                            (!PlayerBufferingPrerollCheckEnabled || position > PlayerBufferingPrerollCheckOffset) &&
                            isPositionStuck &&
                            isStalled &&
                            bufferDuration < PlayerBufferingDangerZone
                        ) {
                            playerBufferState.numSame++;
                            if (playerBufferState.numSame >= PlayerBufferingSameStateCount) {
                                console.log('[VAFT] Resolving real buffering stall pos:' + position + ' buffer:' + bufferDuration);
                                doTwitchPlayerTask(!PlayerBufferingDoPlayerReload, PlayerBufferingDoPlayerReload);
                                playerBufferState.lastFixTime = Date.now();
                                playerBufferState.numSame = 0;
                            }
                        } else {
                            playerBufferState.numSame = 0;
                        }

                        playerBufferState.position = position;
                        playerBufferState.bufferedPosition = bufferedPosition;
                        playerBufferState.bufferDuration = bufferDuration;
                    }
                }
            } catch (err) {
                playerForMonitoringBuffering = null;
            }
        }

        if (!playerForMonitoringBuffering) {
            const playerAndState = getPlayerAndState();
            if (playerAndState?.player && playerAndState?.state) {
                playerForMonitoringBuffering = {
                    player: playerAndState.player,
                    state: playerAndState.state
                };
            }
        }

        const isLive = playerForMonitoringBuffering?.state?.props?.content?.type === 'live';
        if (playerBufferState.isLive && !isLive) {
            updateAdblockBanner({ hasAds: false });
        }
        playerBufferState.isLive = isLive;

        setTimeout(monitorPlayerBuffering, PlayerBufferingDelay);
    }

    let adBlockRepositionInterval = null;

    function repositionAdBlockDot() {
        const dot = document.querySelector('.vaft-ad-indicator');
        if (!dot) return false;

        const fsElement = document.fullscreenElement || document.webkitFullscreenElement;
        if (fsElement) {
            dot.style.position = 'absolute';
            dot.style.top = '16px';
            dot.style.left = '16px';
            if (dot.parentElement !== fsElement) {
                fsElement.appendChild(dot);
            }
            return true;
        }

        const video = document.querySelector('video');
        if (video) {
            const rect = video.getBoundingClientRect();
            if (rect.width > 50 && rect.height > 50) {
                dot.style.position = 'fixed';
                dot.style.top = `${rect.top + 16}px`;
                dot.style.left = `${rect.left + 16}px`;
                if (dot.parentElement !== document.body) {
                    document.body.appendChild(dot);
                }
                return true;
            }
        }

        const playerContainer = document.querySelector('[data-a-target="player-container"]') ||
                                document.querySelector('[data-a-target="video-player"]') ||
                                document.querySelector('.video-player__container') ||
                                document.querySelector('.video-ref') ||
                                document.querySelector('.persistent-player');
        if (playerContainer) {
            const rect = playerContainer.getBoundingClientRect();
            if (rect.width > 50 && rect.height > 50) {
                dot.style.position = 'fixed';
                dot.style.top = `${rect.top + 16}px`;
                dot.style.left = `${rect.left + 16}px`;
                if (dot.parentElement !== document.body) {
                    document.body.appendChild(dot);
                }
                return true;
            }
        }

        return false;
    }

    window.addEventListener('resize', repositionAdBlockDot, { passive: true });
    window.addEventListener('scroll', repositionAdBlockDot, { passive: true });
    document.addEventListener('fullscreenchange', repositionAdBlockDot);
    document.addEventListener('webkitfullscreenchange', repositionAdBlockDot);

    function updateAdblockBanner(data) {
        if (!ShowAdBlockBanner) {
            if (data) {
                isActivelyStrippingAds = Boolean(data.isStrippingAdSegments);
            }
            return;
        }

        let adBlockDot = document.querySelector('.vaft-ad-indicator');
        if (!adBlockDot) {
            adBlockDot = document.createElement('div');
            adBlockDot.className = 'vaft-ad-indicator';
            adBlockDot.title = 'Publicité en cours de contournement (VAFT)';
            adBlockDot.style.cssText = 'width: 10px !important; height: 10px !important; background: #00f0ff !important; border-radius: 50% !important; box-shadow: 0 0 8px #00f0ff, 0 0 16px rgba(0, 240, 255, 0.7) !important; position: fixed; top: -100px; left: -100px; z-index: 999999 !important; pointer-events: none !important; opacity: 0; transition: opacity 0.4s ease !important;';
            document.body.appendChild(adBlockDot);
        }

        const isPositioned = repositionAdBlockDot();

        if (data) {
            isActivelyStrippingAds = Boolean(data.isStrippingAdSegments);
            if (data.hasAds) {
                const isBypassed = data.isCleanStream || data.isStrippingAdSegments;
                adBlockDot.title = isBypassed
                    ? (data.isMidroll ? 'Publicité midroll contournée (VAFT)' : 'Publicité pré-roll contournée (VAFT)')
                    : (data.isMidroll ? 'Publicité midroll détectée, contournement en cours (VAFT)' : 'Publicité pré-roll détectée, contournement en cours (VAFT)');
                if (isPositioned) {
                    adBlockDot.style.opacity = '0.9';
                }
                if (!adBlockRepositionInterval) {
                    adBlockRepositionInterval = setInterval(() => {
                        if (repositionAdBlockDot()) {
                            adBlockDot.style.opacity = '0.9';
                        }
                    }, 200);
                }
            } else {
                adBlockDot.style.opacity = '0';
                if (adBlockRepositionInterval) {
                    clearInterval(adBlockRepositionInterval);
                    adBlockRepositionInterval = null;
                }
            }
        }
    }

    function getPlayerAndState() {
        function findReactNode(root, constraint) {
            if (!root) return null;
            if (root.stateNode && constraint(root.stateNode)) {
                return root.stateNode;
            }
            let node = root.child;
            while (node) {
                const result = findReactNode(node, constraint);
                if (result) return result;
                node = node.sibling;
            }
            return null;
        }

        function findReactRootNode() {
            const rootNode = document.querySelector('#root');
            if (rootNode?._reactRootContainer?._internalRoot?.current) {
                return rootNode._reactRootContainer._internalRoot.current;
            }
            if (rootNode) {
                const containerKey = Object.keys(rootNode).find(x => x.startsWith('__reactContainer'));
                if (containerKey) {
                    return rootNode[containerKey];
                }
            }
            return null;
        }

        const reactRootNode = findReactRootNode();
        if (!reactRootNode) return null;

        let player = findReactNode(reactRootNode, node => node.setPlayerActive && node.props?.mediaPlayerInstance);
        player = player?.props?.mediaPlayerInstance ? player.props.mediaPlayerInstance : null;
        if (player?.playerInstance) {
            player = player.playerInstance;
        }
        const playerState = findReactNode(reactRootNode, node => node.setSrc && node.setInitialPlaybackSettings);

        return {
            player: player,
            state: playerState
        };
    }

    function doTwitchPlayerTask(isPausePlay, isReload) {
        const playerAndState = getPlayerAndState();
        if (!playerAndState?.player || !playerAndState?.state) return;

        const { player, state: playerState } = playerAndState;
        if (player.isPaused() || player.core?.paused) return;

        playerBufferState.lastFixTime = Date.now();
        playerBufferState.numSame = 0;

        if (isPausePlay) {
            player.pause();
            setTimeout(() => {
                try { player.play(); } catch {}
            }, 50);
            return;
        }

        if (isReload) {
            const lsKeyQuality = 'video-quality';
            const lsKeyMuted = 'video-muted';
            const lsKeyVolume = 'volume';
            let currentQualityLS = null;
            let currentMutedLS = null;
            let currentVolumeLS = null;

            try {
                currentQualityLS = localStorage.getItem(lsKeyQuality);
                currentMutedLS = localStorage.getItem(lsKeyMuted);
                currentVolumeLS = localStorage.getItem(lsKeyVolume);
            } catch {}

            let currentQuality = player?.getQuality?.();
            let currentMuted = player?.isMuted?.();
            let currentVolume = player?.getVolume?.();

            if (currentQualityLS) {
                try {
                    const parsed = JSON.parse(currentQualityLS);
                    if (parsed?.quality) currentQuality = parsed.quality;
                } catch {}
            }
            if (currentMutedLS) {
                try {
                    const parsed = JSON.parse(currentMutedLS);
                    if (typeof parsed?.muted === 'boolean') currentMuted = parsed.muted;
                } catch {}
            }
            if (currentVolumeLS) {
                try {
                    const parsed = JSON.parse(currentVolumeLS);
                    if (typeof parsed?.volume === 'number') currentVolume = parsed.volume;
                } catch {}
            }

            postTwitchWorkerMessage('TriggeredPlayerReload');
            playerState.setSrc({ isLive: true, login: playerState.props.content.login });

            setTimeout(() => {
                if (currentQuality && player.setQuality) {
                    player.setQuality(currentQuality);
                }
                if (typeof currentMuted === 'boolean' && player.setMuted) {
                    player.setMuted(currentMuted);
                }
                if (typeof currentVolume === 'number' && player.setVolume) {
                    player.setVolume(currentVolume);
                }
            }, 100);
        }
    }

    function postTwitchWorkerMessage(key, value) {
        for (const worker of twitchWorkers) {
            try {
                worker.postMessage({ key, value });
            } catch {}
        }
    }

    async function handleWorkerFetchRequest(fetchRequest) {
        let responseData = null;
        try {
            const response = await (window.realFetch || window.fetch)(fetchRequest.url, fetchRequest.options);
            const body = await response.text();
            responseData = {
                id: fetchRequest.id,
                status: response.status,
                statusText: response.statusText,
                headers: Object.fromEntries(response.headers.entries()),
                body: body
            };
        } catch (err) {
            responseData = {
                id: fetchRequest.id,
                error: err.message || 'Fetch failed'
            };
        }
        return responseData;
    }

    function getHeaderValue(headers, key) {
        if (!headers) return null;
        if (headers instanceof Headers) {
            return headers.get(key);
        }
        if (typeof headers === 'object') {
            const lowerKey = key.toLowerCase();
            for (const [k, v] of Object.entries(headers)) {
                if (k.toLowerCase() === lowerKey && typeof v === 'string') {
                    return v;
                }
            }
        }
        return null;
    }

    function hookFetch() {
        const targetWindows = [window];
        if (typeof unsafeWindow !== 'undefined' && unsafeWindow !== window) {
            targetWindows.push(unsafeWindow);
        }

        for (const targetWin of targetWindows) {
            const realFetch = targetWin.fetch;
            targetWin.realFetch = realFetch;

            targetWin.fetch = function (url, init, ...args) {
                if (typeof url === 'string' && url.includes('gql')) {
                    const headers = init?.headers;
                    if (headers) {
                        const deviceId = getHeaderValue(headers, 'X-Device-Id') || getHeaderValue(headers, 'Device-ID');
                        if (deviceId && GQLDeviceID !== deviceId) {
                            GQLDeviceID = deviceId;
                            postTwitchWorkerMessage('UpdateDeviceId', GQLDeviceID);
                        }

                        const clientVer = getHeaderValue(headers, 'Client-Version');
                        if (clientVer && clientVer !== ClientVersion) {
                            ClientVersion = clientVer;
                            postTwitchWorkerMessage('UpdateClientVersion', ClientVersion);
                        }

                        const clientSess = getHeaderValue(headers, 'Client-Session-Id');
                        if (clientSess && clientSess !== ClientSession) {
                            ClientSession = clientSess;
                            postTwitchWorkerMessage('UpdateClientSession', ClientSession);
                        }

                        const clientInteg = getHeaderValue(headers, 'Client-Integrity');
                        if (clientInteg && clientInteg !== ClientIntegrityHeader) {
                            ClientIntegrityHeader = clientInteg;
                            postTwitchWorkerMessage('UpdateClientIntegrityHeader', ClientIntegrityHeader);
                        }

                        const auth = getHeaderValue(headers, 'Authorization');
                        if (auth && auth !== AuthorizationHeader) {
                            AuthorizationHeader = auth;
                            postTwitchWorkerMessage('UpdateAuthorizationHeader', AuthorizationHeader);
                        }
                    }
                }
                return realFetch.apply(this, arguments);
            };
        }
    }

    function onContentLoaded() {
        try {
            Object.defineProperty(document, 'visibilityState', {
                get: () => 'visible',
                configurable: true
            });
        } catch {}

        try {
            Object.defineProperty(document, 'hidden', {
                get: () => false,
                configurable: true
            });
        } catch {}

        const blockEvent = e => {
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();
        };

        const onVisibilityChange = e => {
            const videos = document.getElementsByTagName('video');
            if (videos.length > 0) {
                if (!playerBufferState.hasStreamStarted) {
                    playerBufferState.hasStreamStarted = true;
                }
                if (videos[0].paused && !videos[0].ended) {
                    try { videos[0].play(); } catch {}
                }
            }
            blockEvent(e);
        };

        document.addEventListener('visibilitychange', onVisibilityChange, true);
        document.addEventListener('webkitvisibilitychange', onVisibilityChange, true);
        document.addEventListener('mozvisibilitychange', onVisibilityChange, true);
        document.addEventListener('hasFocus', blockEvent, true);

        try {
            const keysToCache = [
                'video-quality',
                'video-muted',
                'volume',
                'lowLatencyModeEnabled',
                'persistenceEnabled'
            ];
            const cachedValues = new Map();
            for (const key of keysToCache) {
                try {
                    cachedValues.set(key, localStorage.getItem(key));
                } catch {}
            }

            const realSetItem = localStorage.setItem.bind(localStorage);
            localStorage.setItem = function (key, value) {
                if (cachedValues.has(key)) {
                    cachedValues.set(key, value);
                }
                return realSetItem(key, value);
            };

            const realGetItem = localStorage.getItem.bind(localStorage);
            localStorage.getItem = function (key) {
                if (cachedValues.has(key)) {
                    const v = cachedValues.get(key);
                    if (v !== null && v !== undefined) return v;
                }
                return realGetItem(key);
            };
        } catch (err) {
            localStorageHookFailed = true;
        }
    }

    declareOptions(window);
    hookWindowWorker();
    hookFetch();

    if (PlayerBufferingFix) {
        monitorPlayerBuffering();
    }

    if (document.readyState === 'complete' || document.readyState === 'interactive') {
        onContentLoaded();
    } else {
        window.addEventListener('DOMContentLoaded', onContentLoaded, { once: true });
    }

    window.simulateAds = (depth = 1, timeoutSec = 10) => {
        if (depth <= 0) {
            SimulatedAdsDepth = 0;
            postTwitchWorkerMessage('SimulateAds', 0);
            updateAdblockBanner({ hasAds: false });
            return `[VAFT] Simulation d'annonces DÉSACTIVÉE.`;
        }
        SimulatedAdsDepth = depth;
        console.log(`[VAFT] Triggering SimulatedAds (depth: ${depth}) on ${twitchWorkers.length} worker(s)`);
        postTwitchWorkerMessage('SimulateAds', depth);
        updateAdblockBanner({ hasAds: true, isMidroll: false, isStrippingAdSegments: false });
        if (timeoutSec > 0) {
            setTimeout(() => {
                if (SimulatedAdsDepth === depth) {
                    window.simulateAds(0);
                }
            }, timeoutSec * 1000);
        }
        return `[VAFT] Simulation d'annonces: ACTIVÉE (niveau ${depth}) - Arrêt auto dans ${timeoutSec}s (${twitchWorkers.length} worker(s) connectés)`;
    };

    window.allSegmentsAreAdSegments = () => {
        postTwitchWorkerMessage('AllSegmentsAreAdSegments');
    };

    if (typeof unsafeWindow !== 'undefined') {
        try {
            unsafeWindow.simulateAds = window.simulateAds;
            unsafeWindow.allSegmentsAreAdSegments = window.allSegmentsAreAdSegments;
            unsafeWindow.reloadTwitchPlayer = window.reloadTwitchPlayer;
        } catch {}
    }
})();
