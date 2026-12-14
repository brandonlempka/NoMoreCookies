/*
 * NoMoreCookies — content script entry point.
 *
 * Timing is the whole game here. The static stylesheet is already applied
 * by the time this runs, so known banners never paint. Everything below is
 * about catching the ones that show up later: on load, on scroll, on exit
 * intent, or ten seconds in when a timer fires.
 */

(function () {
    "use strict";

    var NMC = window.NMC;
    var api = NMC.api;
    var state = NMC.state;

    /* ------------------------------------------------------------ *
     * Settings
     * ------------------------------------------------------------ */

    function merge(stored) {
        var s = {};
        Object.keys(NMC.DEFAULTS).forEach(function (k) {
            s[k] = stored && stored[k] !== undefined ? stored[k] : NMC.DEFAULTS[k];
        });
        s.categories = Object.assign({}, NMC.DEFAULTS.categories, (stored && stored.categories) || {});
        return s;
    }

    function hostMatches(host, entry) {
        if (!host || !entry) return false;
        host = host.toLowerCase().replace(/^www\./, "");
        entry = entry.toLowerCase().replace(/^www\./, "");
        return host === entry || host.endsWith("." + entry);
    }

    function isAllowlisted(host, list) {
        for (var i = 0; i < (list || []).length; i++) {
            if (hostMatches(host, list[i])) return true;
        }
        return false;
    }

    function refreshContext() {
        var get;
        try {
            get = api.storage.local.get(null);
        } catch (e) {
            get = null;
        }
        if (!get || typeof get.then !== "function") {
            standDown();
            return Promise.resolve();
        }

        return get
            .then(function (stored) {
                state.settings = merge(stored);
                /* Nothing is excused, so which site this is cannot matter. */
                if (state.isTop || !state.settings.allowlist.length) return location.hostname;
                return topHost();
            })
            .then(function (host) {
                state.host = host;
                state.allowed = !isAllowlisted(host, state.settings.allowlist);
                state.settingsReady = true;
                NMC.applyClasses();
                if (!state.allowed || !state.settings.enabled) NMC.restoreAll();
            })
            .catch(standDown);
    }

    /* Settings we could not read, or a frame that cannot tell which site
       it is on, mean a pause or an exclusion cannot be honoured. Fail
       closed: do nothing to this frame rather than everything. A later
       settings change that reads cleanly turns it back on. */
    function standDown() {
        state.allowed = false;
        state.settingsReady = true;
        NMC.applyClasses();
        NMC.restoreAll();
    }

    /* A sub-frame cannot read the top-level hostname cross-origin. WebKit
       and Chromium hand it over anyway as the last ancestorOrigins entry;
       failing that, the background script can read it off the tab. Never
       fall back to this frame's own host: an embed's host is not on the
       user's list, so that guess would switch us on inside an excused
       site. No answer rejects, and refreshContext stands down. */
    function topHost() {
        try {
            var ao = location.ancestorOrigins;
            var h = ao && ao.length ? new URL(ao[ao.length - 1]).hostname : "";
            if (h) return Promise.resolve(h);
        } catch (e) {
            /* opaque ("null") origin: ask the background script */
        }
        return NMC.send({ type: "nmc:tophost" }).then(function (res) {
            if (!res || !res.host) throw new Error("top host unknown");
            return res.host;
        });
    }

    /* ------------------------------------------------------------ *
     * Scan scheduling
     * ------------------------------------------------------------ */

    var pending = null;
    var scanCount = 0;

    function interval() {
        /* Back off once a page has proven to be mutation-heavy. */
        if (scanCount < 20) return 150;
        if (scanCount < 60) return 400;
        return 1200;
    }

    function schedule(delay) {
        if (pending) return;
        pending = setTimeout(function () {
            pending = null;
            run();
        }, delay === undefined ? interval() : delay);
    }

    function run() {
        if (!state.settingsReady) return;
        if (!state.settings.enabled || !state.allowed) return;
        scanCount++;
        try {
            window.NMC_CMP.run();
        } catch (e) {
            /* ignore */
        }
        try {
            window.NMC_HEUR.scan();
        } catch (e) {
            /* ignore */
        }
    }

    /* ------------------------------------------------------------ *
     * Triggers
     * ------------------------------------------------------------ */

    function startObserver() {
        var target = document.documentElement;
        if (!target) return;

        var mo = new MutationObserver(function () {
            schedule();
        });

        try {
            mo.observe(target, {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ["style", "class", "open", "hidden", "aria-modal", "aria-hidden"]
            });
        } catch (e) {
            /* ignore */
        }
    }

    /* The gating classes live on <html>, which the page owns too. React 19
       strips every attribute off <html> and <body> when a hydration error
       makes it fall back to a client render (Next.js App Router sites, Best
       Buy among them), and plenty of sites assign documentElement.className
       outright. Losing "nmc-off" quietly re-arms every cosmetic rule on a
       paused or excused site, and nothing would put it back until the next
       settings change. So put the classes back whenever they go missing.

       applyClasses() only writes when something is actually wrong, so its
       own fix-up produces one more record and then goes quiet. The cap is
       for a page that fights back by rewriting the attribute every time. */
    function guardClasses() {
        var html = document.documentElement;
        if (!html) return;

        var fixes = 0;
        var mo = new MutationObserver(function () {
            if (!state.settingsReady) return;
            var before = html.className;
            NMC.applyClasses();
            if (html.className !== before && ++fixes > 50) mo.disconnect();
        });

        try {
            mo.observe(html, { attributes: true, attributeFilter: ["class"] });
        } catch (e) {
            /* ignore */
        }
    }

    /* Timers, because plenty of pop-ups are on a plain setTimeout. */
    var SWEEPS = [0, 300, 800, 1500, 3000, 5000, 8000, 12000, 20000, 30000];

    function startSweeps() {
        SWEEPS.forEach(function (ms) {
            setTimeout(function () {
                schedule(0);
            }, ms);
        });
    }

    function startEventTriggers() {
        var opts = { passive: true, capture: true };

        /* Scroll-triggered and exit-intent pop-ups. */
        window.addEventListener("scroll", function () {
            schedule(200);
        }, opts);

        document.addEventListener("mouseout", function (e) {
            if (!e.relatedTarget && e.clientY <= 0) schedule(0);
        }, opts);

        window.addEventListener("blur", function () {
            schedule(300);
        }, opts);

        document.addEventListener("visibilitychange", function () {
            if (!document.hidden) schedule(300);
        }, opts);

        window.addEventListener("load", function () {
            schedule(0);
            setTimeout(function () {
                schedule(0);
            }, 600);
        }, opts);

        /* Single-page apps swap the whole view without a navigation. */
        window.addEventListener("popstate", function () {
            schedule(300);
        }, opts);
    }

    /* ------------------------------------------------------------ *
     * Popup <-> content messaging
     * ------------------------------------------------------------ */

    function onMessage(msg) {
        if (!msg || !msg.type) return;

        switch (msg.type) {
            case "nmc:getState":
                /* Only the top frame answers, otherwise every iframe races
                   to reply and the popup gets whichever arrives first. */
                if (!state.isTop) return;
                return Promise.resolve({
                    host: state.host,
                    allowed: state.allowed,
                    items: NMC.summary()
                });

            case "nmc:restore":
                NMC.restore(msg.id);
                return Promise.resolve({ ok: true });

            case "nmc:restoreAll":
                NMC.restoreAll();
                return Promise.resolve({ ok: true });

            case "nmc:rescan":
                run();
                return Promise.resolve({ ok: true });

            case "nmc:settingsChanged":
                return refreshContext().then(function () {
                    schedule(0);
                    return { ok: true };
                });
        }
    }

    try {
        /* sendResponse plus `return true` rather than a returned promise:
           Safari takes either, Chromium only reliably takes this one. */
        api.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
            var result = onMessage(msg);
            if (!result || typeof result.then !== "function") return false;
            result.then(sendResponse, function () {
                sendResponse(null);
            });
            return true;
        });
    } catch (e) {
        /* ignore */
    }

    try {
        api.storage.onChanged.addListener(function (changes, area) {
            if (area !== "local") return;
            refreshContext().then(function () {
                schedule(0);
            });
        });
    } catch (e) {
        /* ignore */
    }

    /* ------------------------------------------------------------ *
     * Boot
     * ------------------------------------------------------------ */

    function whenBody(fn) {
        if (document.body) return fn();
        var mo = new MutationObserver(function () {
            if (document.body) {
                mo.disconnect();
                fn();
            }
        });
        mo.observe(document.documentElement, { childList: true });
    }

    refreshContext().then(function () {
        schedule(0);
    });

    startObserver();
    guardClasses();
    startEventTriggers();

    whenBody(function () {
        /* Record what shipped with the page so "appeared later" means
           something. Banners in the initial HTML still get scored, they
           just do not collect that particular point. */
        try {
            window.NMC_HEUR.baseline();
        } catch (e) {
            /* ignore */
        }
        startSweeps();
    });
})();
