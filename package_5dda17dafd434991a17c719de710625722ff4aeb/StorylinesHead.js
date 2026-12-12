// The page's own icons, and a touch-sized layout on phones. Runs while the app loads, before its window is sized.
(function () {
    // GitHub Pages serves the app from a sub-folder, where the browser's default /favicon.ico is someone else's,
    // so the icons are named here (the installed app takes them from manifest.webmanifest).
    function addIcon(rel, href, sizes) {
        var link = document.createElement("link");
        link.rel = rel;
        link.href = href;
        if (sizes) {
            link.sizes = sizes;
        }
        document.head.appendChild(link);
    }
    addIcon("icon", "./icons/favicon-32.png", "32x32");
    addIcon("icon", "./icons/favicon-16.png", "16x16");
    addIcon("apple-touch-icon", "./icons/apple-touch-icon.png", "180x180");

    // Phones: the app's controls are sized for a mouse and read small under a thumb, so the whole app is drawn
    // about 15% larger there, the way a reader zooms a page: the layout gets a slightly narrower window (never
    // under 320 px, the narrowest phone layout) and the page is scaled back up to the screen. Tablets and
    // computers are left as they are.
    var coarse = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
    var shortSide = Math.min(window.screen.width, window.screen.height);
    var meta = document.querySelector('meta[name="viewport"]');

    // Touch screens: the on-screen keyboard shrinks the page instead of covering its bottom, so the app sees the
    // smaller window, keeps the caret above the keyboard and moves its tab bar and notices out of the way.
    var keyboard = ", interactive-widget=resizes-content";
    if (coarse && meta && (meta.getAttribute("content") || "").indexOf("interactive-widget") < 0) {
        meta.setAttribute("content", (meta.getAttribute("content") || "width=device-width, initial-scale=1") + keyboard);
    }

    if (!coarse || !meta || shortSide <= 0 || shortSide >= 600) {
        return;
    }

    var scale = Math.min(1.15, shortSide / 320);
    if (scale <= 1.01) {
        return;
    }

    function applyViewport() {
        var portrait = !window.matchMedia("(orientation: landscape)").matches;
        var screenWidth = portrait ? shortSide : Math.max(window.screen.width, window.screen.height);
        var width = Math.round(screenWidth / scale);
        var zoom = (screenWidth / width).toFixed(4);
        meta.setAttribute("content",
            "width=" + width + ", initial-scale=" + zoom + ", minimum-scale=" + zoom + ", maximum-scale=" + zoom + ", user-scalable=no"
            + keyboard);
    }
    applyViewport();
    window.matchMedia("(orientation: landscape)").addEventListener("change", applyViewport);

    // The app draws at the screen's pixel density; the zoom above would otherwise stretch that drawing and blur it.
    var density = Object.getOwnPropertyDescriptor(window, "devicePixelRatio")
        || Object.getOwnPropertyDescriptor(Window.prototype, "devicePixelRatio");
    if (density && density.get && density.configurable !== false) {
        Object.defineProperty(window, "devicePixelRatio", {
            configurable: true,
            get: function () {
                var pageScale = window.visualViewport ? window.visualViewport.scale : 1;
                return density.get.call(window) * (pageScale > 0 ? pageScale : 1);
            },
        });
    }
})();
