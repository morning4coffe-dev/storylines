// Spelling dictionaries in the browser for Storylines (integration plan B1). LibreOffice's Hunspell dictionaries are
// downloaded once, after the writer agrees, checked against their pinned SHA-256, and kept in Cache Storage (not in
// the app's IndexedDB file system, which is held in memory). The app reads them and checks the words itself; the
// writing never leaves the browser.
(function () {
    "use strict";

    const CACHE_NAME = "storylines-spelling-v1";
    const loaded = new Map();
    let received = 0;

    async function sha256(bytes) {
        const digest = await crypto.subtle.digest("SHA-256", bytes);
        return Array.from(new Uint8Array(digest), function (b) { return b.toString(16).padStart(2, "0"); }).join("");
    }

    globalThis.storylinesSpelling = {
        supported: function () {
            return typeof caches !== "undefined" && typeof crypto !== "undefined" && !!crypto.subtle;
        },

        isInstalled: async function (filesJson) {
            const cache = await caches.open(CACHE_NAME);
            for (const file of JSON.parse(filesJson)) {
                if (!(await cache.match(file.url))) {
                    return false;
                }
            }
            return true;
        },

        received: function () {
            return received;
        },

        install: async function (filesJson) {
            received = 0;
            const cache = await caches.open(CACHE_NAME);
            for (const file of JSON.parse(filesJson)) {
                if (await cache.match(file.url)) {
                    received += file.bytes;
                    continue;
                }
                const response = await fetch(file.url, { credentials: "omit" });
                if (!response.ok || !response.body) {
                    throw new Error("The spelling dictionary download failed (HTTP " + response.status + ").");
                }
                const reader = response.body.getReader();
                const bytes = new Uint8Array(file.bytes);
                let length = 0;
                for (;;) {
                    const chunk = await reader.read();
                    if (chunk.done) {
                        break;
                    }
                    if (length + chunk.value.length > file.bytes) {
                        await reader.cancel();
                        throw new Error("The spelling dictionary download is larger than expected.");
                    }
                    bytes.set(chunk.value, length);
                    length += chunk.value.length;
                    received += chunk.value.length;
                }
                if (length !== file.bytes || (await sha256(bytes)) !== file.sha256.toLowerCase()) {
                    throw new Error("The spelling dictionary download doesn't match its pinned checksum, so it wasn't kept.");
                }
                await cache.put(file.url, new Response(bytes, { headers: { "Content-Type": "application/octet-stream" } }));
            }
        },

        remove: async function (filesJson) {
            const cache = await caches.open(CACHE_NAME);
            for (const file of JSON.parse(filesJson)) {
                await cache.delete(file.url);
            }
        },

        // Reads a kept file, checks it again, and holds it for take(); returns its length.
        load: async function (url, size, hash) {
            const cache = await caches.open(CACHE_NAME);
            const response = await cache.match(url);
            if (!response) {
                throw new Error("The spelling dictionary " + url + " isn't downloaded.");
            }
            const bytes = new Uint8Array(await response.arrayBuffer());
            if (bytes.length !== size || (await sha256(bytes)) !== hash.toLowerCase()) {
                throw new Error("The spelling dictionary " + url + " doesn't match its pinned checksum.");
            }
            loaded.set(url, bytes);
            return bytes.length;
        },

        take: function (url, destination) {
            const bytes = loaded.get(url);
            loaded.delete(url);
            if (!bytes || bytes.length !== destination.byteLength) {
                throw new Error("The spelling dictionary doesn't fit.");
            }
            destination.set(bytes);
        },
    };
})();
